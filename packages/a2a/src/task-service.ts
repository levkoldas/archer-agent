import type { TaskPushNotificationConfig } from "@a2a-js/sdk";
import { createHash, randomUUID } from "node:crypto";
import { getEnv } from "@robinhood-agent/config";
import { a2aTask, a2aTaskMessage, db } from "@robinhood-agent/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { A2aError } from "./errors.js";
import type { A2aPrincipalContext } from "./principal-context.js";
import { cancelRemoteTask } from "./outbound-client.js";
import { getAgentConnectionById } from "./repository.js";
import { preparePushConfig, registerPushConfig, verifyPushConfig } from "./push-repository.js";
import { createOrResumeA2aTaskCommandSchema, type CreateOrResumeA2aTaskCommand } from "./schemas.js";
import { notifyTaskChannel } from "./task-event-relay.js";
import {
  countActiveTasksPerPrincipal, findTaskByInboundMessage, getOwnedTask, getScopedTask, insertTask, insertTaskMessage,
  lockTask, scheduleOutboundTaskSync, scheduleTaskExecution, statusEvent, writeTaskEvents, type A2aTaskRow, type A2aTaskTransaction,
} from "./task-repository.js";
import { isTerminalState } from "./task-state.js";

/** Persists inbound commands before workers or wire observers can see them. */
export class A2aTaskService {
  async createOrResumeTask(
    context: A2aPrincipalContext,
    raw: CreateOrResumeA2aTaskCommand,
    push?: TaskPushNotificationConfig,
  ): Promise<A2aTaskRow> {
    const parsed = createOrResumeA2aTaskCommandSchema.safeParse(raw);
    if (!parsed.success) throw new A2aError("a2a_malformed_request");
    const command = parsed.data;
    const serialized = JSON.stringify(command.initialMessageParts);
    const canonicalHash = createHash("sha256").update(serialized).digest("hex");
    const idempotencyKeyHash = command.idempotencyKey
      ? createHash("sha256").update(command.idempotencyKey).digest("hex") : null;
    const prepared = push ? await preparePushConfig(push) : undefined;
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${context.tenantId}:${context.principalId}`}, 0))`);
      const scope = { principalId: context.principalId, tenantId: context.tenantId };
      const existing = command.taskId ? await getScopedTask({ ...scope, taskId: command.taskId }, tx)
        : await findTaskByInboundMessage(context.principalId, context.tenantId, command.messageId, tx);
      const [idempotent] = idempotencyKeyHash ? await tx.select().from(a2aTask).where(and(
        eq(a2aTask.principalId, scope.principalId), eq(a2aTask.tenantId, scope.tenantId),
        eq(a2aTask.idempotencyKeyHash, idempotencyKeyHash),
      )).limit(1) : [];
      if (idempotent && existing && existing.id !== idempotent.id) throw replayConflict();
      const matched = existing ?? idempotent;
      const now = new Date();
      let task: A2aTaskRow;
      if (matched) {
        task = await lockTask(tx, matched.id);
        if ((command.contextId && command.contextId !== task.contextId) || (command.skillId && command.skillId !== task.skillId)) {
          throw replayConflict();
        }
        const [message] = await tx.select({ hash: a2aTaskMessage.canonicalHash }).from(a2aTaskMessage)
          .where(and(eq(a2aTaskMessage.taskId, task.id), eq(a2aTaskMessage.messageId,
            idempotent && !command.taskId ? task.initialMessageId : command.messageId))).limit(1);
        if (message) {
          if (canonicalHash !== message.hash) throw replayConflict();
          return { task, changed: false };
        }
        if (!command.taskId || task.state !== "input_required" || task.cancelRequestedAt) {
          throw new A2aError("a2a_task_state_conflict", { status: 409 });
        }
      } else {
        const active = await countActiveTasksPerPrincipal(scope.principalId, scope.tenantId, tx);
        if (active >= getEnv().A2A_MAX_ACTIVE_TASKS_PER_PRINCIPAL) {
          throw new A2aError("a2a_quota_exhausted", { status: 429, retryable: true });
        }
        task = await insertTask({
          direction: "inbound", ...scope, userId: context.userId ?? null,
          localTaskId: randomUUID(), contextId: command.contextId ?? randomUUID(),
          initialMessageId: command.messageId, idempotencyKeyHash, skillId: command.skillId ?? null,
          acceptedOutputModes: command.acceptedOutputModes, historyLength: command.historyLength ?? null,
          requestMetadata: redactMetadata(command.requestMetadata),
          submittedAt: now, retentionExpiresAt: new Date(now.getTime() + getEnv().A2A_TASK_RETENTION_DAYS * 86_400_000),
        }, tx);
      }
      await persistInboundMessage(tx, task, command.messageId, command.initialMessageParts, serialized, canonicalHash);
      const pushConfig = prepared ? await registerPushConfig(tx, task, prepared) : undefined;
      const next = matched ? await writeTaskEvents(tx, task, [statusEvent(task, "working")], { state: "working", interruptedAt: null })
        : await writeTaskEvents(tx, task, [{ eventType: "task_created", payload: {
          taskId: task.localTaskId, contextId: task.contextId, state: task.state, timestamp: now.toISOString(),
        } }]);
      await scheduleTaskExecution(tx, next);
      return { task: next, changed: true, pushConfig };
    });
    if (result.changed) await notifyTaskChannel(result.task);
    // The task is durable once committed. Finish its registration even if the wire call disconnects.
    if (prepared && result.pushConfig) await verifyPushConfig(result.pushConfig, prepared.challenge);
    return result.task;
  }

  async requestCancellation(context: A2aPrincipalContext, taskId: string): Promise<A2aTaskRow> {
    const task = await getScopedTask({ principalId: context.principalId, tenantId: context.tenantId, taskId });
    return requestCancellation(task);
  }
}

export async function resumeOwnedTask(userId: string, taskId: string, response: string): Promise<void> {
  const task = await getOwnedTask(userId, taskId);
  if (task.direction !== "inbound") throw new A2aError("a2a_unsupported_operation", { status: 409 });
  const parts = [{ kind: "text", text: response, mediaType: "text/plain" }];
  const serialized = JSON.stringify(parts);
  const updated = await db.transaction(async (tx) => {
    const current = await lockTask(tx, task.id);
    if (current.userId !== userId || current.state !== "input_required" || current.cancelRequestedAt) {
      throw new A2aError("a2a_task_state_conflict", { status: 409 });
    }
    await persistInboundMessage(tx, current, randomUUID(), parts, serialized, createHash("sha256").update(serialized).digest("hex"));
    const resumed = await writeTaskEvents(tx, current, [statusEvent(current, "working")], { state: "working", interruptedAt: null });
    await scheduleTaskExecution(tx, resumed);
    return resumed;
  });
  await notifyTaskChannel(updated);
}

export async function cancelOwnedTask(userId: string, taskId: string): Promise<void> {
  const task = await getOwnedTask(userId, taskId);
  if (task.direction === "inbound") {
    await requestCancellation(task);
    return;
  }
  if (task.state === "canceled") return;
  if (isTerminalState(task.state) || task.tenantId !== userId || !task.connectionId || !task.remoteTaskId) {
    throw new A2aError("a2a_task_not_cancelable", { status: 409 });
  }
  const connection = await getAgentConnectionById(task.connectionId);
  if (!connection || connection.userId !== userId || connection.deletedAt) {
    throw new A2aError("a2a_connection_not_found", { status: 404 });
  }
  let state: string;
  try {
    state = await cancelRemoteTask({
      connection, remoteTaskId: task.remoteTaskId, contextId: task.contextId,
      interfaceFingerprint: task.requestMetadata["remoteInterfaceFingerprint"],
    });
  } catch (cause) {
    throw new A2aError("a2a_task_not_cancelable", { status: 409, cause });
  }
  if (state !== "canceled") throw new A2aError("a2a_task_not_cancelable", { status: 409 });
  await db.transaction(async (tx) => {
    const current = await lockTask(tx, task.id);
    if (current.userId !== userId) throw new A2aError("a2a_task_not_found", { status: 404 });
    if (current.state === "canceled") return;
    if (isTerminalState(current.state)) throw new A2aError("a2a_task_not_cancelable", { status: 409 });
    await writeTaskEvents(tx, current, [statusEvent(current, "canceled")], {
      state: "canceled", cancelRequestedAt: new Date(), interruptedAt: null, failureCode: null, failureDetail: null,
    });
  });
}

export async function retryOwnedTaskSync(userId: string, taskId: string): Promise<void> {
  const task = await getOwnedTask(userId, taskId);
  if (task.direction !== "outbound" || task.tenantId !== userId || !task.connectionId || !task.remoteTaskId) {
    throw new A2aError("a2a_task_not_found", { status: 404 });
  }
  await db.transaction(async (tx) => {
    const current = await lockTask(tx, task.id);
    if (current.userId !== userId) throw new A2aError("a2a_task_not_found", { status: 404 });
    if (isTerminalState(current.state)) throw new A2aError("a2a_task_state_conflict", { status: 409 });
    // Re-enable stale recovery as well as the immediate explicit retry.
    const queued = current.failureCode ? await writeTaskEvents(tx, current, [], { failureCode: null, failureDetail: null }) : current;
    await scheduleOutboundTaskSync(tx, queued);
  });
}


async function persistInboundMessage(
  tx: A2aTaskTransaction, task: A2aTaskRow, messageId: string, partsJson: unknown[], serialized: string, canonicalHash: string,
): Promise<void> {
  const [latest] = await tx.select({ ordinal: a2aTaskMessage.ordinal }).from(a2aTaskMessage)
    .where(eq(a2aTaskMessage.taskId, task.id)).orderBy(desc(a2aTaskMessage.ordinal)).limit(1);
  await insertTaskMessage({
    taskId: task.id, messageId, contextId: task.contextId, role: "user", direction: "inbound",
    ordinal: (latest?.ordinal ?? 0) + 1, partsJson, metadata: {}, canonicalHash,
    byteCount: Buffer.byteLength(serialized), provenance: { direction: "inbound" },
  }, tx);
}

async function requestCancellation(task: A2aTaskRow): Promise<A2aTaskRow> {
  const canceled = await db.transaction(async (tx) => {
    const current = await lockTask(tx, task.id);
    if (current.userId !== task.userId || current.principalId !== task.principalId) {
      throw new A2aError("a2a_task_not_found", { status: 404 });
    }
    if (isTerminalState(current.state)) {
      if (current.state === "canceled") return current;
      throw new A2aError("a2a_task_not_cancelable", { status: 409 });
    }
    const now = new Date();
    const leased = current.leaseExpiresAt && current.leaseExpiresAt > now;
    const requested = { eventType: "cancel_requested" as const,
      payload: { taskId: current.localTaskId, contextId: current.contextId, requestedAt: now.toISOString() } };
    if (!leased) {
      return writeTaskEvents(tx, current, current.cancelRequestedAt ? [statusEvent(current, "canceled")]
        : [requested, statusEvent(current, "canceled")], { state: "canceled", cancelRequestedAt: current.cancelRequestedAt ?? now });
    }
    if (current.cancelRequestedAt) return current;
    const updated = await writeTaskEvents(tx, current, [requested], { cancelRequestedAt: now });
    await scheduleTaskExecution(tx, updated, true);
    return updated;
  });
  if (canceled.eventSequence !== task.eventSequence) await notifyTaskChannel(canceled);
  return canceled;
}

function replayConflict() {
  return new A2aError("a2a_message_replay_conflict", { status: 409 });
}

function redactMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const sensitive = /authorization|token|secret|password|key|credential|bearer|cookie/i;
  for (const [key, value] of Object.entries(metadata)) {
    if (!sensitive.test(key) && !(typeof value === "string" && sensitive.test(value.slice(0, 256)))) result[key] = value;
  }
  return result;
}
