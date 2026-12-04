import type { SendMessageRequest } from "@a2a-js/sdk";
import { randomUUID } from "node:crypto";
import { getEnv } from "@robinhood-agent/config";
import { db } from "@robinhood-agent/db";
import { A2aError } from "./errors.js";
import { createA2aClient } from "./client-factory.js";
import { decryptA2aCredentialEnvelope } from "./credential-envelope.js";
import { buildOutboundMessage, type DataReleaseManifest } from "./data-release.js";
import { contentHash, outboundTaskState, sanitizeOutboundResponse, type OutboundTaskSnapshot, type SanitizedA2aResult } from "./result-sanitizer.js";
import { selectedOutboundInterface } from "./interface-selector.js";
import type { A2aAgentConnectionRow, A2aAgentSkillRow } from "./repository.js";
import { getAgentConnectionById, getAgentSkill, listAgentInterfaces } from "./repository.js";
import { insertTask, insertTaskMessage, scheduleOutboundTaskSync, statusEvent, storeOutboundTaskOutput, writeTaskEvents } from "./task-repository.js";
import type { A2aDataScope, A2aTaskState } from "./constants.js";
import { isInterruptedState, isTerminalState } from "./task-state.js";

/** Per-connection outbound concurrency budget (§22.7). */
const CONNECTION_SEMAPHORES = new Map<string, { active: number; waiters: Array<() => void> }>();

async function acquireConnectionSlot(connectionId: string): Promise<() => void> {
  const state = CONNECTION_SEMAPHORES.get(connectionId) ?? { active: 0, waiters: [] };
  CONNECTION_SEMAPHORES.set(connectionId, state);
  if (state.active < 2) state.active += 1;
  else await new Promise<void>((resolve) => state.waiters.push(resolve));
  return () => {
    const next = state.waiters.shift();
    if (next) next(); // Hand the occupied slot directly to the next waiter.
    else if (--state.active === 0) CONNECTION_SEMAPHORES.delete(connectionId);
  };
}

/**
 * Outbound remote-task execution (§15.9, §6.5). Every send rechecks runtime
 * authorization immediately before the call: owner match, enabled/connected,
 * exact revisions and fingerprints from the run snapshot, skill approval, data
 * scope subset, delegation depth, and connection budget.
 */
export async function executeOutboundDelegation(input: {
  userId: string;
  connectionId: string;
  skillId: string;
  instruction: string;
  contextScopes: readonly A2aDataScope[];
  runId: string;
  runSnapshot: {
    configurationRevision: number;
    cardRevision: number;
    authRevision: number;
    interfaceFingerprint: string;
    cardFingerprint: string;
    skillFingerprints: Record<string, string>;
    allowedDataScopes: readonly A2aDataScope[];
    delegationDepthBudget: number;
  };
}): Promise<SanitizedA2aResult> {
  const connection = await getAgentConnectionById(input.connectionId);
  if (!connection || connection.userId !== input.userId || !connection.enabled || connection.status !== "connected") {
    throw new A2aError("a2a_connection_unauthorized", { status: 403 });
  }
  if (
    connection.configurationRevision !== input.runSnapshot.configurationRevision ||
    connection.cardRevision !== input.runSnapshot.cardRevision ||
    connection.authRevision !== input.runSnapshot.authRevision ||
    connection.publicCardFingerprint !== input.runSnapshot.cardFingerprint
  ) {
    throw new A2aError("a2a_connection_unauthorized", { status: 409 });
  }
  if (input.runSnapshot.delegationDepthBudget < 1 ||
      !input.runSnapshot.allowedDataScopes.includes("user_instruction") ||
      input.contextScopes.some((scope) => !input.runSnapshot.allowedDataScopes.includes(scope))) {
    throw new A2aError("a2a_data_scope_denied", { status: 403 });
  }
  const selected = await reviewedOutboundInterface(connection, input.runSnapshot.interfaceFingerprint);
  // Build the request before acquiring a slot; validation errors cannot leak capacity.
  const messageId = randomUUID();
  const contextId = randomUUID();
  const { message, manifest } = buildOutboundMessage({
    messageId,
    contextId,
    instruction: input.instruction,
    contextScopes: input.contextScopes,
    policy: {
      allowedScopes: input.runSnapshot.allowedDataScopes,
      connectionId: input.connectionId,
      skillId: input.skillId,
      cardRevision: input.runSnapshot.cardRevision,
    },
  });
  const request: SendMessageRequest = {
    tenant: selected.tenant ?? "",
    message,
    configuration: {
      acceptedOutputModes: ["text/plain", "application/json"],
      taskPushNotificationConfig: undefined,
      returnImmediately: false,
    },
    metadata: { skillId: input.skillId },
  };
  const releaseSlot = await acquireConnectionSlot(connection.id);
  const { result, skill } = await (async () => {
    try {
      const headers = await credentialHeadersFor(connection);
      const client = await createA2aClient({
        interfaceUrl: selected.url, interfaceOrigin: selected.origin, binding: selected.binding,
        tenant: selected.tenant, label: connection.label, headers,
      });
      const skill = await getAgentSkill(input.connectionId, input.skillId);
      if (skill.cardRevision !== connection.cardRevision || skill.permission !== "allow_delegate" ||
          !skill.enabled || skill.driftStatus !== "approved" || skill.removedAt ||
          skill.approvedFingerprint !== skill.aggregateFingerprint ||
          input.runSnapshot.skillFingerprints[input.skillId] !== skill.aggregateFingerprint) {
        throw new A2aError("a2a_skill_not_approved", { status: 403 });
      }
      if (skill.risk !== "public_read_context" && skill.risk !== "private_read_context") {
        throw new A2aError("a2a_skill_policy_denied", { status: 403 });
      }
      if (manifest.categories.some((scope) => !skill.allowedDataScopes.includes(scope))) {
        throw new A2aError("a2a_data_scope_denied", { status: 403 });
      }
      await assertOutboundConnectionCurrent(connection);
      const result = await client.sendMessage(request, {
        signal: AbortSignal.timeout(getEnv().A2A_BLOCKING_REQUEST_TIMEOUT_MS),
      });
      return { result, skill };
    } finally {
      releaseSlot();
    }
  })();
  const { result: sanitized, snapshot } = sanitizeOutboundResponse({
    result,
    expectedContextId: contextId,
    remoteAgent: connection.label,
    skill: skill.name,
    connectionId: connection.id,
    cardRevision: connection.cardRevision,
    skillFingerprint: skill.aggregateFingerprint,
  });
  await persistOutboundTask({
    connection,
    skill,
    messageId,
    contextId,
    manifest,
    instruction: input.instruction,
    snapshot,
    interfaceFingerprint: selected.interfaceFingerprint,
  });
  return sanitized;
}

async function persistOutboundTask(input: {
  connection: A2aAgentConnectionRow;
  skill: A2aAgentSkillRow;
  messageId: string;
  contextId: string;
  manifest: DataReleaseManifest;
  instruction: string;
  snapshot: OutboundTaskSnapshot;
  interfaceFingerprint: string;
}): Promise<void> {
  const now = new Date();
  const { state, taskId: remoteTaskId } = input.snapshot;
  const terminal = isTerminalState(state);
  await db.transaction(async (tx) => {
    const task = await insertTask({
      direction: "outbound",
      principalId: null,
      tenantId: input.connection.userId ?? "outbound",
      userId: input.connection.userId,
      connectionId: input.connection.id,
      localTaskId: randomUUID(),
      remoteTaskId: remoteTaskId || null,
      contextId: input.contextId,
      initialMessageId: input.messageId,
      idempotencyKeyHash: null,
      skillId: input.skill.id,
      state,
      acceptedOutputModes: ["text/plain", "application/json"],
      requestMetadata: { manifest: input.manifest, remoteInterfaceFingerprint: input.interfaceFingerprint },
      delegationDepth: 1,
      submittedAt: now,
      startedAt: state === "submitted" ? null : now,
      interruptedAt: isInterruptedState(state) ? now : null,
      retentionExpiresAt: new Date(now.getTime() + getEnv().A2A_TASK_RETENTION_DAYS * 86_400_000),
    }, tx);
    const instruction = input.instruction.slice(0, 4_096);
    await insertTaskMessage({
      taskId: task.id,
      messageId: input.messageId,
      contextId: input.contextId,
      role: "user",
      direction: "outbound",
      ordinal: 1,
      partsJson: [{ kind: "text", text: instruction, mediaType: "text/plain" }],
      metadata: {},
      canonicalHash: contentHash({ manifest: input.manifest }),
      byteCount: Buffer.byteLength(instruction),
      provenance: { manifest: input.manifest },
    }, tx);
    const events = terminal ? await storeOutboundTaskOutput(tx, task, input.snapshot) : [];
    events.push(statusEvent(task, state));
    const saved = await writeTaskEvents(tx, task, events);
    if (!terminal && remoteTaskId) await scheduleOutboundTaskSync(tx, saved);
  });
}

export async function reviewedOutboundInterface(
  connection: A2aAgentConnectionRow, expectedFingerprint?: unknown,
) {
  if (!connection.enabled || connection.deletedAt || connection.revokedAt || connection.status !== "connected") {
    throw new A2aError("a2a_connection_unauthorized", { status: 403 });
  }
  const selected = selectedOutboundInterface(connection, await listAgentInterfaces(connection.id));
  if (!selected || (expectedFingerprint !== undefined && selected.interfaceFingerprint !== expectedFingerprint)) {
    throw new A2aError("a2a_interface_unsupported");
  }
  return selected;
}

/** Recheck after constructing credentials and the guarded client, before any wire call. */
export async function assertOutboundConnectionCurrent(connection: A2aAgentConnectionRow): Promise<void> {
  const current = await getAgentConnectionById(connection.id);
  if (!current || current.userId !== connection.userId || current.deletedAt || current.revokedAt ||
      !current.enabled || current.status !== "connected") {
    throw new A2aError("a2a_connection_unauthorized", { status: 403 });
  }
  if (current.configurationRevision !== connection.configurationRevision ||
      current.cardRevision !== connection.cardRevision || current.authRevision !== connection.authRevision) {
    throw new A2aError("a2a_connection_unauthorized", { status: 409, retryable: true });
  }
}

export async function credentialHeadersFor(connection: A2aAgentConnectionRow): Promise<Record<string, string>> {
  if (connection.authType === "none") return {};
  if (connection.selectedInterfaceOrigin !== connection.cardOrigin ||
      !connection.encryptedCredentialEnvelope || !connection.credentialKid ||
      (connection.credentialExpiresAt !== null && connection.credentialExpiresAt.getTime() <= Date.now())) {
    throw new A2aError("a2a_connection_unauthorized", { status: 401 });
  }
  const payload = await decryptA2aCredentialEnvelope(connection.encryptedCredentialEnvelope, {
    userId: connection.userId ?? "",
    connectionId: connection.id,
    authFingerprint: connection.authFingerprint,
    credentialKid: connection.credentialKid,
  });
  if (payload.type !== connection.authType ||
      (payload.expiresAt !== undefined && Date.parse(payload.expiresAt) <= Date.now())) {
    throw new A2aError("a2a_connection_unauthorized", { status: 401 });
  }
  return payload.type === "bearer"
    ? { Authorization: `Bearer ${payload.token}` }
    : payload.type === "api_key_header"
      ? { [payload.headerName]: payload.token }
      : { Authorization: `Bearer ${payload.accessToken}` };
}

/**
 * Cancel a remote outbound task (§12.5): never "cancel" a remote task locally
 * without sending remote CancelTask and recording whether the remote accepted
 * it. Returns the remote task state after cancellation.
 */
export async function cancelRemoteTask(input: {
  connection: A2aAgentConnectionRow;
  remoteTaskId: string;
  contextId: string;
  interfaceFingerprint?: unknown;
}): Promise<A2aTaskState> {
  const selected = await reviewedOutboundInterface(input.connection, input.interfaceFingerprint);
  const headers = await credentialHeadersFor(input.connection);
  const client = await createA2aClient({
    interfaceUrl: selected.url, interfaceOrigin: selected.origin, binding: selected.binding,
    tenant: selected.tenant, label: input.connection.label, headers,
  });
  await assertOutboundConnectionCurrent(input.connection);
  const canceled = await client.cancelTask({
    tenant: selected.tenant ?? "",
    id: input.remoteTaskId,
    metadata: undefined,
  }, { signal: AbortSignal.timeout(getEnv().A2A_BLOCKING_REQUEST_TIMEOUT_MS) });
  if (canceled.id !== input.remoteTaskId || canceled.contextId !== input.contextId) {
    throw new A2aError("a2a_remote_result_unsafe");
  }
  return outboundTaskState(canceled.status?.state);
}
