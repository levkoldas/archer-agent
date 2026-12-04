import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { validateHeaderValue } from "node:http";
import type { TaskPushNotificationConfig } from "@a2a-js/sdk";
import { getEnv } from "@robinhood-agent/config";
import { decryptJsonEnvelope, encryptJsonEnvelope } from "@robinhood-agent/crypto";
import { a2aPushConfig, a2aPushDelivery, db } from "@robinhood-agent/db";
import { createGuardedAuthorizationFetch, RemoteBoundaryError, validateUrlForEgress } from "@robinhood-agent/remote-security";
import { and, eq, inArray, lte } from "drizzle-orm";
import { errors as joseErrors } from "jose";
import { z } from "zod";
import { A2aError } from "./errors.js";
import {
  activatePushDeliveries, insertPushConfig, listPushConfigs, lockTask, updatePushConfigCas,
  type A2aPushConfigRow, type A2aTaskRow, type A2aTaskTransaction,
} from "./task-repository.js";

const callbackEnvelopeSchema = z.object({
  version: z.literal(1),
  scheme: z.string(),
  credentials: z.string().min(1),
  callbackUrlHash: z.string(),
  configId: z.string(),
});
type PreparedPush = {
  challenge: string;
  configId: string;
  callbackUrl: string;
  callbackUrlHash: string;
  callbackOriginHash: string;
  authType: string;
  encryptedCallbackEnvelope: string | null;
};

export async function preparePushConfig(input: TaskPushNotificationConfig): Promise<PreparedPush> {
  const { authentication } = input;
  const scheme = authentication?.scheme.toLowerCase();
  if (!authentication && input.token) {
    throw new A2aError("a2a_malformed_request", { detail: "Use push authentication instead of a standalone token." });
  }
  if (authentication && (!scheme || !["bearer", "basic", "hmac"].includes(scheme) || !authentication.credentials)) {
    throw new A2aError("a2a_malformed_request", { detail: "Invalid push authentication scheme or credentials." });
  }
  const credentials = authentication?.credentials;
  if (credentials && scheme !== "hmac") {
    try {
      validateHeaderValue("authorization", credentials);
    } catch (cause) {
      throw new A2aError("a2a_malformed_request", { cause });
    }
  }
  const validated = await validateUrlForEgress(input.url).catch((cause: unknown) => {
    if (cause instanceof RemoteBoundaryError) throw callbackRequestError(cause);
    throw cause;
  });
  if (validated.url.search || validated.url.hash) throw new A2aError("a2a_malformed_request");
  const configId = randomUUID();
  const encryptedCallbackEnvelope = authentication ? await encryptJsonEnvelope({
    version: 1, scheme: authentication.scheme, credentials: authentication.credentials,
    callbackUrlHash: validated.endpointUrlHash, configId,
  } satisfies z.input<typeof callbackEnvelopeSchema>) : null;
  return {
    challenge: randomBytes(32).toString("base64url"),
    configId,
    callbackUrl: validated.url.href,
    callbackUrlHash: validated.endpointUrlHash,
    callbackOriginHash: digest(validated.origin),
    authType: authentication?.scheme ?? "none",
    encryptedCallbackEnvelope,
  };
}

export async function registerPushConfig(tx: A2aTaskTransaction, task: A2aTaskRow, prepared: PreparedPush) {
  const { challenge, ...values } = prepared;
  const configs = await listPushConfigs(task, tx);
  const now = new Date();
  for (const config of configs) {
    if (config.status === "pending_verification" && config.verificationChallengeExpiresAt && config.verificationChallengeExpiresAt <= now) {
      await deleteStoredPushConfig(tx, config, now);
    }
  }
  const activeCount = configs.filter((config) => config.status !== "pending_verification" ||
    !config.verificationChallengeExpiresAt || config.verificationChallengeExpiresAt > now).length;
  if (activeCount >= getEnv().A2A_MAX_PUSH_CONFIGS_PER_TASK) {
    throw new A2aError("a2a_quota_exhausted", { status: 429 });
  }
  return insertPushConfig(tx, {
    ...values,
    taskId: task.id,
    principalId: task.principalId,
    tenantId: task.tenantId,
    status: "pending_verification",
    authFingerprint: digest(`${values.callbackUrlHash}:${values.configId}`),
    verificationChallengeHash: digest(challenge),
    verificationChallengeExpiresAt: new Date(now.getTime() + getEnv().A2A_PUSH_CHALLENGE_TTL_SECONDS * 1_000),
  });
}

export async function verifyPushConfig(config: A2aPushConfigRow, challenge: string, signal?: AbortSignal): Promise<A2aPushConfigRow> {
  const expiresAt = config.verificationChallengeExpiresAt?.getTime() ?? 0;
  let failure: { error: unknown } | undefined;
  try {
    signal?.throwIfAborted();
    const remaining = expiresAt - Date.now();
    if (remaining <= 0 || config.verificationChallengeHash !== digest(challenge)) throw verificationExpired();
    const deadline = AbortSignal.timeout(Math.min(remaining, getEnv().A2A_PUSH_TIMEOUT_MS));
    await acknowledgeChallenge(config, challenge, signal ? AbortSignal.any([deadline, signal]) : deadline);
  } catch (error) {
    failure = { error: error instanceof RemoteBoundaryError ? callbackRequestError(error)
      : error instanceof A2aError ? error : new A2aError("a2a_internal_error", { status: 500, cause: error }) };
  }

  const active = await db.transaction(async (tx) => {
    // Serialize with event fanout (including terminal/canceled events), delete and retention.
    await lockTask(tx, config.taskId);
    const now = new Date();
    if (failure || signal?.aborted || expiresAt <= now.getTime()) {
      if (!await deleteStoredPushConfig(tx, config, now)) throw new A2aError("a2a_task_not_found", { status: 404 });
      return undefined;
    }
    const saved = await updatePushConfigCas(tx, config, {
      status: "active", verifiedAt: now, verificationChallengeHash: null, verificationChallengeExpiresAt: null,
    });
    if (!saved) throw new A2aError("a2a_task_not_found", { status: 404 });
    await activatePushDeliveries(tx, saved.id);
    return saved;
  });
  if (active) return active;
  signal?.throwIfAborted();
  if (failure) throw failure.error;
  throw verificationExpired();
}

async function acknowledgeChallenge(config: A2aPushConfigRow, challenge: string, signal: AbortSignal): Promise<void> {
  const body = JSON.stringify({ type: "archer-a2a-validation", challenge, configId: config.configId });
  const validated = await validateUrlForEgress(config.callbackUrl);
  const headers = await callbackAuthHeaders(config, validated.endpointUrlHash, body, `verify:${config.configId}`, "0");
  if (signal.aborted) throw new RemoteBoundaryError("remote_request_timed_out");
  const fetchImpl = createGuardedAuthorizationFetch({ allowedOrigins: [validated.origin], timeoutMs: getEnv().A2A_PUSH_TIMEOUT_MS, maxResponseBytes: 4_096 });
  const response = await fetchImpl(validated.url, {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body, signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 408) throw new RemoteBoundaryError("remote_request_timed_out");
    if (isRetryablePushStatus(response.status)) throw new RemoteBoundaryError("remote_server_unavailable");
  } else {
    const text = await response.text();
    if (text === challenge) return;
    try {
      const value: unknown = JSON.parse(text);
      if (value && typeof value === "object" && "challenge" in value && value.challenge === challenge) return;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw new A2aError("a2a_malformed_request", { detail: "Push callback did not acknowledge verification." });
}

export function isRetryablePushStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

function verificationExpired(): A2aError {
  return new A2aError("a2a_malformed_request", { detail: "Push callback verification expired." });
}

function callbackRequestError(cause: RemoteBoundaryError): A2aError {
  if (cause.code === "remote_request_timed_out") {
    return new A2aError("a2a_remote_timeout", { status: 504, retryable: true, cause });
  }
  if (cause.code === "remote_server_unavailable") {
    return new A2aError("a2a_remote_unavailable", { status: 502, retryable: true, cause });
  }
  return new A2aError("a2a_malformed_request", { detail: "Push callback failed URL, response or authentication validation.", cause });
}

export async function deleteStoredPushConfig(tx: A2aTaskTransaction, config: A2aPushConfigRow, now = new Date()): Promise<boolean> {
  const deleted = await updatePushConfigCas(tx, config, {
    status: "deleted", deletedAt: now, verificationChallengeHash: null, verificationChallengeExpiresAt: null,
    encryptedCallbackEnvelope: null,
  });
  if (!deleted) return false;
  await tx.update(a2aPushDelivery).set({
    status: "dead_lettered", completedAt: now, nextAttemptAt: null, retryable: false, terminalError: "config_inactive",
  }).where(and(eq(a2aPushDelivery.pushConfigId, config.id), inArray(a2aPushDelivery.status, ["pending", "retrying"])));
  return true;
}

export async function expirePushConfigs(): Promise<void> {
  const now = new Date();
  const expired = await db.select({ id: a2aPushConfig.id, taskId: a2aPushConfig.taskId }).from(a2aPushConfig)
    .where(and(eq(a2aPushConfig.status, "pending_verification"), lte(a2aPushConfig.verificationChallengeExpiresAt, now)))
    .orderBy(a2aPushConfig.verificationChallengeExpiresAt).limit(50);
  for (const { id, taskId } of expired) {
    await db.transaction(async (tx) => {
      const task = await lockTask(tx, taskId).catch((error: unknown) => {
        if (error instanceof A2aError && error.code === "a2a_task_not_found") return undefined;
        throw error;
      });
      if (!task) return; // Retention purged the task after the expiry scan.
      const config = (await listPushConfigs(task, tx)).find((entry) => entry.id === id);
      if (config?.status === "pending_verification" && config.verificationChallengeExpiresAt &&
          config.verificationChallengeExpiresAt <= now) await deleteStoredPushConfig(tx, config, now);
    });
  }
}

export async function callbackAuthHeaders(
  config: A2aPushConfigRow, callbackUrlHash: string, body: string, deliveryId: string, sequence: string,
): Promise<Record<string, string>> {
  const authType = config.authType.toLowerCase();
  if (callbackUrlHash !== config.callbackUrlHash) throw new RemoteBoundaryError("remote_url_not_allowed");
  const timestamp = new Date().toISOString();
  const nonce = randomBytes(16).toString("hex");
  const headers: Record<string, string> = {
    "x-archer-a2a-delivery-id": deliveryId,
    "x-archer-a2a-event-sequence": sequence,
    "x-archer-a2a-timestamp": timestamp,
    "x-archer-a2a-nonce": nonce,
  };
  if (authType === "none" && !config.encryptedCallbackEnvelope) return headers;
  if (!["bearer", "basic", "hmac"].includes(authType) || !config.encryptedCallbackEnvelope) {
    throw new RemoteBoundaryError("remote_header_not_allowed");
  }
  const payload = await decryptJsonEnvelope<unknown>(config.encryptedCallbackEnvelope).catch((cause: unknown) => {
    if (cause instanceof joseErrors.JOSEError || cause instanceof SyntaxError) {
      throw new RemoteBoundaryError("remote_header_not_allowed", { cause });
    }
    throw cause;
  });
  const parsed = callbackEnvelopeSchema.safeParse(payload);
  if (!parsed.success || parsed.data.configId !== config.configId || parsed.data.callbackUrlHash !== config.callbackUrlHash ||
      parsed.data.scheme.toLowerCase() !== authType) throw new RemoteBoundaryError("remote_header_not_allowed");
  const { scheme, credentials } = parsed.data;
  if (authType === "hmac") {
    headers["x-archer-a2a-signature"] = createHmac("sha256", credentials)
      .update([deliveryId, sequence, timestamp, nonce, body].join("\n")).digest("hex");
  } else {
    headers["authorization"] = `${scheme} ${credentials}`;
  }
  return headers;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
