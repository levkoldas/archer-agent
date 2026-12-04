import { generateAgentCardSignature, type AgentCard } from "@a2a-js/sdk";
import {
  A2AError as SdkError, ContentTypeNotSupportedError, ExtendedAgentCardNotConfiguredError,
  JsonRpcUnsupportedOperationError, RequestMalformedError, RestUnsupportedOperationError,
  PushNotificationNotSupportedError,
  TaskNotCancelableError, TaskNotFoundError, UnsupportedOperationError,
} from "@a2a-js/sdk/errors";
import { GRPC_STATUS_CODE, GrpcUnsupportedOperationError } from "@a2a-js/sdk/errors/grpc";
import type { A2ARequestHandler, ExtendedAgentCardProvider, ServerCallContext } from "@a2a-js/sdk/server";
import * as jose from "jose";
import { getEnv } from "@robinhood-agent/config";
import { activeAgentCardSigningKids, agentCardSigningKeyMaterial } from "./agent-card-signing.js";
import { A2aError, A2aTaskService, a2aPushService, buildExtendedAgentCard, buildPublicAgentCard } from "@robinhood-agent/a2a";
import {
  isTerminalState, isInterruptedState, listTaskSnapshots, loadTaskSnapshot, principalFromContext,
  relayTaskEvents, submitMessage, taskSummary, type A2A_OPERATION_SCOPES, type A2aTaskRow,
} from "@robinhood-agent/a2a/internal";
import { createLogger } from "@robinhood-agent/logging";
import { requestSignal, restPushPage } from "./request-context.js";

const log = createLogger({ component: "a2a-gateway-handlers" });
const taskService = new A2aTaskService();
const openStreams = new Map<string, number>();

// ---------------------------------------------------------------------------
// Agent Card signing caches (§7.5). The public Agent Card is process-stable
// until env/key rotation, so the signed result is cached with the same 5-minute
// TTL pattern as the auth JWKS cache; imported signing keys are cached per kid
// (key material comes from env and only changes at deployment).
// ---------------------------------------------------------------------------

const SIGNED_PUBLIC_CARD_CACHE_TTL_MS = 300_000;
let signedPublicCardCache: { card: AgentCard; expiresAt: number } | undefined;
const importedCardSigningKeys = new Map<string, jose.CryptoKey>();


/** Build the signed public Agent Card provider (§7.5). The signed card is
 * cached with a 5-minute TTL so per-request card serving does not re-import
 * JWKs and re-sign on every request. */
export async function signedPublicAgentCard(): Promise<AgentCard> {
  const now = Date.now();
  if (signedPublicCardCache && signedPublicCardCache.expiresAt > now) return signedPublicCardCache.card;
  const card = await signAgentCard(buildPublicAgentCard());
  signedPublicCardCache = { card, expiresAt: Date.now() + SIGNED_PUBLIC_CARD_CACHE_TTL_MS };
  return card;
}

async function signAgentCard(card: AgentCard): Promise<AgentCard> {
  const env = getEnv();
  // §7.5 rotation: overlapping old/new signatures are supported — the active
  // kid list may be comma-separated so both generations verify during the
  // deployment overlap window. The old signature is removed only after the
  // maximum cache/deployment overlap window.
  const activeKids = activeAgentCardSigningKids(env.A2A_AGENT_CARD_SIGNING_ACTIVE_KID);
  if (activeKids.length === 0) return card;
  let signed = card;
  for (const kid of activeKids) {
    const keyMaterial = agentCardSigningKeyMaterial(kid);
    if (!keyMaterial) continue;
    try {
      let imported = importedCardSigningKeys.get(kid);
      if (!imported) {
        imported = (await jose.importJWK(JSON.parse(keyMaterial) as jose.JWK)) as jose.CryptoKey;
        importedCardSigningKeys.set(kid, imported);
      }
      const signer = generateAgentCardSignature(imported, { alg: "ES256", kid, typ: "JOSE" });
      signed = await signer(signed);
    } catch (error) {
      log.error({ err: error, kid }, "agent card signing failed; serving card without this signature");
    }
  }
  return signed;
}

const extendedCardProvider: ExtendedAgentCardProvider = async (context) => {
  const principal = principalFromContext(context);
  const operationScopes = principal.operationScopes;
  if (!operationScopes.includes("a2a:card:extended")) {
    // Official SDK error mapping: extended-agent-card-not-configured.
    throw new ExtendedAgentCardNotConfiguredError("The extended agent card is not configured for this caller.");
  }
  const permittedSkills = principal.skillScopes
    .filter((scope: string) => scope.startsWith("a2a:skill:"))
    .map((scope: string) => scope.slice("a2a:skill:".length));
  const card = buildExtendedAgentCard({
    principalId: principal.principalId,
    tenantId: principal.tenantId,
    permittedSkillIds: permittedSkills,
  });
  return signAgentCard(card);
};

/** SDK bindings share one handler backed by the durable task ledger, not an SDK writeback store. */
export function createA2aRequestHandler(binding: "rest" | "jsonrpc" | "grpc"): A2ARequestHandler {
  function scopeError(message: string): SdkError {
    switch (binding) {
      case "rest": return new RestUnsupportedOperationError({ message, statusCode: 403 });
      case "grpc": return new GrpcUnsupportedOperationError({ message, status: GRPC_STATUS_CODE.PERMISSION_DENIED });
      case "jsonrpc": return new JsonRpcUnsupportedOperationError({ message });
    }
  }

  function requireOperation(context: ServerCallContext, scope: (typeof A2A_OPERATION_SCOPES)[number]) {
    const principal = principalFromContext(context);
    if (!principal.operationScopes.includes(scope)) throw scopeError("The caller lacks the required scope.");
    return principal;
  }

  function statusError(message: string, statusCode: number, grpcStatus: number): SdkError {
    const error = new SdkError(message);
    if (binding === "rest") return Object.assign(error, { transport: "rest", statusCode });
    if (binding === "grpc") return Object.assign(error, { transport: "grpc", status: grpcStatus });
    return error;
  }

  function mapError(error: unknown) {
    if (!(error instanceof A2aError)) return error;
    switch (error.code) {
      case "a2a_insufficient_scope": return scopeError(error.message);
      case "a2a_push_config_conflict": return binding === "jsonrpc" ? new UnsupportedOperationError(error.message)
        : statusError(error.message, error.status, GRPC_STATUS_CODE.ALREADY_EXISTS);
      case "a2a_quota_exhausted": return statusError(error.message, error.status, GRPC_STATUS_CODE.RESOURCE_EXHAUSTED);
      case "a2a_remote_timeout": return statusError(error.message, error.status, GRPC_STATUS_CODE.DEADLINE_EXCEEDED);
      case "a2a_remote_unavailable": return statusError(error.message, error.status, GRPC_STATUS_CODE.UNAVAILABLE);
      default: return wireError(error);
    }
  }

  function deadlineError(): SdkError {
    return statusError("The request deadline expired; the task remains retrievable.", 504, GRPC_STATUS_CODE.DEADLINE_EXCEEDED);
  }

  async function wire<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw mapError(error);
    }
  }
  return {
    getAgentCard: () => Promise.resolve(buildPublicAgentCard()),
    getAuthenticatedExtendedAgentCard: (_params, context) => extendedCardProvider(context),
    async sendMessage(params, context) {
      return wire(async () => {
        const principal = requireOperation(context, "a2a:message:send");
        const task = await submitMessage(principal, params);
        if (params.configuration?.returnImmediately) return taskSummary(task);
        await waitForTask(task, context, true);
        const snapshot = await loadTaskSnapshot(principal, task.localTaskId, params.configuration?.historyLength);
        if (!isTerminalState(snapshot.row.state) && !isInterruptedState(snapshot.row.state)) throw deadlineError();
        return snapshot.task;
      });
    },
    async *sendMessageStream(params, context) {
      const principal = requireOperation(context, "a2a:message:stream");
      const release = acquireStream(principal.principalId);
      try {
        const task = await submitMessage(principal, params);
        const signal = requestSignal(context);
        if (signal?.aborted) return;
        yield { payload: { $case: "task", value: taskSummary(task) } };
        yield* relayTaskEvents(task, signal);
      } catch (error) {
        throw mapError(error);
      } finally {
        release();
      }
    },
    async *resubscribe(params, context) {
      const principal = requireOperation(context, "a2a:task:subscribe");
      const release = acquireStream(principal.principalId);
      try {
        const { row, task } = await loadTaskSnapshot(principal, params.id);
        if (isTerminalState(row.state)) throw new UnsupportedOperationError("Terminal tasks cannot be subscribed to.");
        const signal = requestSignal(context);
        if (signal?.aborted) return;
        yield { payload: { $case: "task", value: task } };
        yield* relayTaskEvents(row, signal);
      } catch (error) {
        throw mapError(error);
      } finally {
        release();
      }
    },
    getTask: (params, context) => wire(async () =>
      (await loadTaskSnapshot(requireOperation(context, "a2a:task:read"), params.id, params.historyLength)).task),
    listTasks: (params, context) => wire(() => listTaskSnapshots(requireOperation(context, "a2a:task:list"), params)),
    cancelTask: (params, context) => wire(async () => {
      const principal = requireOperation(context, "a2a:task:cancel");
      const task = await taskService.requestCancellation(principal, params.id);
      if (task.state === "canceled") return taskSummary(task);
      await waitForTask(task, context);
      const latest = await loadTaskSnapshot(principal, params.id, 0);
      if (latest.row.state === "canceled") return latest.task;
      if (isTerminalState(latest.row.state)) throw new TaskNotCancelableError();
      throw deadlineError();
    }),
    createTaskPushNotificationConfig: (params, context) => wire(() =>
      a2aPushService.create(requireOperation(context, "a2a:push:manage"), params, requestSignal(context))),
    getTaskPushNotificationConfig: (params, context) => wire(() =>
      a2aPushService.get(requireOperation(context, "a2a:push:manage"), params.taskId, params.id)),
    listTaskPushNotificationConfigs: (params, context) => wire(() =>
      a2aPushService.list(requireOperation(context, "a2a:push:manage"),
        binding === "rest" ? { ...params, ...restPushPage(context) } : params)),
    deleteTaskPushNotificationConfig: (params, context) => wire(() =>
      a2aPushService.delete(requireOperation(context, "a2a:push:manage"), params.taskId, params.id)),
  };
}

async function waitForTask(task: A2aTaskRow, context: ServerCallContext, stopOnInterruption = false): Promise<void> {
  const deadline = AbortSignal.timeout(getEnv().A2A_BLOCKING_REQUEST_TIMEOUT_MS);
  const transport = requestSignal(context);
  const signal = transport ? AbortSignal.any([deadline, transport]) : deadline;
  // Unary calls use their own deadline, not the idle policy for streamed responses.
  const stream = relayTaskEvents(task, signal, stopOnInterruption, Infinity);
  let result = await stream.next();
  while (!result.done) result = await stream.next();
}

function acquireStream(principalId: string): () => void {
  const active = openStreams.get(principalId) ?? 0;
  if (active >= getEnv().A2A_MAX_STREAMS_PER_PRINCIPAL) throw new SdkError("Too many active A2A streams for this principal.");
  openStreams.set(principalId, active + 1);
  return () => {
    const remaining = (openStreams.get(principalId) ?? 1) - 1;
    if (remaining) openStreams.set(principalId, remaining);
    else openStreams.delete(principalId);
  };
}

function wireError(error: unknown): unknown {
  if (!(error instanceof A2aError)) return error;
  switch (error.code) {
    case "a2a_task_not_found": return new TaskNotFoundError(error.message);
    case "a2a_task_not_cancelable": return new TaskNotCancelableError(error.message);
    case "a2a_content_type_not_supported": return new ContentTypeNotSupportedError(error.message);
    case "a2a_push_not_supported": return new PushNotificationNotSupportedError(error.message);
    case "a2a_malformed_request":
    case "a2a_message_replay_conflict": return new RequestMalformedError(error.causeSummary ?? error.message);
    case "a2a_task_state_conflict": return new UnsupportedOperationError(error.message);
    default: return new SdkError(error.message);
  }
}
