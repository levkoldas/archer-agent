import { createHash, randomInt } from "node:crypto";
import { V1PushNotificationSerializer } from "@a2a-js/sdk/server";
import { getEnv } from "@robinhood-agent/config";
import { a2aPushConfig, a2aTask } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { createGuardedAuthorizationFetch, RemoteBoundaryError, validateUrlForEgress } from "@robinhood-agent/remote-security";
import { and, eq, isNull } from "drizzle-orm";
import { callbackAuthHeaders, isRetryablePushStatus } from "./push-repository.js";
import { taskEventResponse } from "./task-event-relay.js";
import { advancePushDelivery, getTaskEventBySequence, schedulePushDeliveries, taskWithinRetention, withDuePushDelivery } from "./task-repository.js";

const log = createLogger({ component: "a2a-push" });
const serializer = new V1PushNotificationSerializer();

export async function deliverPush(deliveryId: string, expectedAttempt: number): Promise<void> {
  await withDuePushDelivery(deliveryId, expectedAttempt, async (delivery, tx) => {
    const [registration] = await tx.select({ config: a2aPushConfig }).from(a2aPushConfig)
      .innerJoin(a2aTask, and(eq(a2aTask.id, a2aPushConfig.taskId), eq(a2aTask.tenantId, a2aPushConfig.tenantId),
        eq(a2aTask.principalId, a2aPushConfig.principalId), eq(a2aTask.direction, "inbound"), taskWithinRetention))
      .where(and(eq(a2aPushConfig.id, delivery.pushConfigId), eq(a2aPushConfig.status, "active"),
        isNull(a2aPushConfig.deletedAt)));
    const config = registration?.config;
    const event = config && await getTaskEventBySequence(config.taskId, delivery.taskEventSequence, tx);
    const update = event && event.payloadHash === delivery.payloadHash ? taskEventResponse(event) : undefined;
    if (!config || !event || !update) {
      await advancePushDelivery(tx, delivery.id, { attempt: expectedAttempt, status: "dead_lettered", completedAt: new Date(),
        nextAttemptAt: null, retryable: false, terminalError: config ? "event_missing_or_invalid" : "config_inactive" });
      return;
    }
    const { body, contentType } = serializer.serialize(update);
    const startedAt = new Date();
    let response: Response | undefined;
    let retryable: boolean;
    let reason = "permanent_callback_failure";
    try {
      const validated = await validateUrlForEgress(config.callbackUrl);
      if (validated.url.search || validated.url.hash) throw new RemoteBoundaryError("remote_url_not_allowed");
      const headers = await callbackAuthHeaders(config, validated.endpointUrlHash, body, delivery.idempotencyKey, String(event.sequence));
      const fetchImpl = createGuardedAuthorizationFetch({ allowedOrigins: [validated.origin], timeoutMs: getEnv().A2A_PUSH_TIMEOUT_MS, maxResponseBytes: 4_096 });
      response = await fetchImpl(validated.url, { method: "POST", headers: { ...headers, "content-type": contentType }, body });
      retryable = isRetryablePushStatus(response.status);
      if (retryable) reason = "callback_retry_exhausted";
    } catch (error) {
      if (!(error instanceof RemoteBoundaryError)) throw error;
      retryable = error.code === "remote_request_timed_out" || error.code === "remote_server_unavailable";
      reason = retryable ? "callback_network_failure" : "callback_policy_or_auth_failure";
      log.warn({ deliveryId, attempt: expectedAttempt, reason }, "A2A callback request failed");
    }
    const responseStatus = response?.status ?? null;
    const responseFingerprint = response ? createHash("sha256").update(String(response.status)).digest("hex").slice(0, 32) : null;
    try {
      await response?.body?.cancel();
    } catch {
      log.debug({ deliveryId }, "A2A callback response cleanup failed after receiving status");
    }
    const env = getEnv();
    if (retryable && expectedAttempt < env.A2A_PUSH_MAX_ATTEMPTS) {
      const base = Math.min(env.A2A_PUSH_MAX_BACKOFF_MS, env.A2A_PUSH_BASE_BACKOFF_MS * 2 ** (expectedAttempt - 1));
      const after = response?.headers.get("retry-after");
      const now = Date.now();
      const retryAfter = !after ? 0 : /^\d+$/.test(after) ? Number(after) * 1_000 : Date.parse(after) - now;
      const jittered = base + randomInt(0, Math.max(1, Math.floor(base / 4)));
      const nextAttemptAt = new Date(now + Math.min(env.A2A_PUSH_MAX_BACKOFF_MS, Math.max(jittered, retryAfter || 0)));
      await advancePushDelivery(tx, delivery.id, { attempt: expectedAttempt, status: "retrying", nextAttemptAt, startedAt,
        responseStatus, responseFingerprint, retryable: true });
      await schedulePushDeliveries(tx, [delivery], expectedAttempt + 1, nextAttemptAt);
      return;
    }
    await advancePushDelivery(tx, delivery.id, { attempt: expectedAttempt, startedAt,
      status: response?.ok ? "delivered" : retryable ? "dead_lettered" : "failed", completedAt: new Date(),
      nextAttemptAt: null, responseStatus, responseFingerprint, retryable: false, terminalError: response?.ok ? null : reason });
  });
}
