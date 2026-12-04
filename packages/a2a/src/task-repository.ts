import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, gt, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  a2aArtifact,
  a2aPushConfig,
  a2aPushDelivery,
  a2aTask,
  a2aTaskEvent,
  a2aTaskMessage,
  agentRun,
  db,
  outboxEvent,
} from "@robinhood-agent/db";
import { outboxTopics } from "@robinhood-agent/queue";
import { A2aError } from "./errors.js";
import type { A2aTaskState } from "./constants.js";
import { contentHash, type OutboundTaskSnapshot } from "./result-sanitizer.js";
import { assertTransition, canObserveOutboundState, isTerminalState } from "./task-state.js";

export type A2aTaskRow = typeof a2aTask.$inferSelect;
type A2aTaskMessageRow = typeof a2aTaskMessage.$inferSelect;
export type A2aTaskEventRow = typeof a2aTaskEvent.$inferSelect;
type A2aArtifactRow = typeof a2aArtifact.$inferSelect;
export type A2aPushConfigRow = typeof a2aPushConfig.$inferSelect;
type A2aPushDeliveryRow = typeof a2aPushDelivery.$inferSelect;

type NewA2aTask = Omit<typeof a2aTask.$inferInsert, "createdAt" | "updatedAt">;
export type A2aTaskTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type NewTaskEvent = Pick<A2aTaskEventRow, "eventType" | "payload">;
type NewTaskArtifact = Omit<typeof a2aArtifact.$inferInsert, "id" | "createdAt" | "updatedAt">;

export const taskWithinRetention = sql<boolean>`(${a2aTask.retentionExpiresAt} is null or ${a2aTask.retentionExpiresAt} > statement_timestamp())`;

// ---------------------------------------------------------------------------
// Tasks (§10.7)
// ---------------------------------------------------------------------------

export async function insertTask(input: NewA2aTask, client: typeof db | A2aTaskTransaction = db): Promise<A2aTaskRow> {
  const [row] = await client.insert(a2aTask).values(input).returning();
  if (!row) throw new A2aError("a2a_internal_error", { status: 500 });
  return row;
}

export async function findTaskByInboundMessage(
  principalId: string,
  tenantId: string,
  initialMessageId: string,
  client: typeof db | A2aTaskTransaction = db,
): Promise<A2aTaskRow | undefined> {
  return (
    await client
      .select()
      .from(a2aTask)
      .where(
        and(
          eq(a2aTask.principalId, principalId),
          eq(a2aTask.tenantId, tenantId),
          eq(a2aTask.initialMessageId, initialMessageId),
        ),
      )
      .limit(1)
  )[0];
}

export async function getScopedTask(input: {
  principalId: string;
  tenantId: string;
  taskId: string;
}, client: typeof db | A2aTaskTransaction = db): Promise<A2aTaskRow> {
  const [row] = await client
    .select()
    .from(a2aTask)
    .where(
      and(
        eq(a2aTask.localTaskId, input.taskId),
        eq(a2aTask.principalId, input.principalId),
        eq(a2aTask.tenantId, input.tenantId),
        taskWithinRetention,
      ),
    )
    .limit(1);
  if (!row) throw new A2aError("a2a_task_not_found", { status: 404 });
  return row;
}

/** Internal queue consumers resolve a persisted UUID, then use its stored
 * principal/tenant. Never use this lookup for caller-supplied protocol IDs. */
export async function getTaskForWorker(taskId: string): Promise<A2aTaskRow | undefined> {
  const [row] = await db.select().from(a2aTask).where(and(eq(a2aTask.id, taskId), taskWithinRetention)).limit(1);
  return row;
}

export async function getOwnedTask(
  userId: string, taskId: string, client: typeof db | A2aTaskTransaction = db,
): Promise<A2aTaskRow> {
  const [task] = await client.select().from(a2aTask)
    .where(and(eq(a2aTask.id, taskId), eq(a2aTask.userId, userId), taskWithinRetention));
  if (!task) throw new A2aError("a2a_task_not_found", { status: 404 });
  return task;
}

export function listOwnedTasks(input: {
  userId: string;
  state?: A2aTaskState | undefined;
  direction?: A2aTaskRow["direction"] | undefined;
  cursor?: string | undefined;
  pageSize: number;
}) {
  const conditions = [eq(a2aTask.userId, input.userId), taskWithinRetention];
  if (input.state) conditions.push(eq(a2aTask.state, input.state));
  if (input.direction) conditions.push(eq(a2aTask.direction, input.direction));
  return paginateTasks(input, conditions, db);
}

export async function listScopedTasks(input: {
  principalId: string;
  tenantId: string;
  state?: A2aTaskState;
  contextId?: string;
  statusTimestampAfter?: string;
  cursor?: string;
  pageSize: number;
}, client: typeof db | A2aTaskTransaction = db): Promise<{ rows: A2aTaskRow[]; nextCursor: string | null; totalSize: number }> {
  const conditions = [
    eq(a2aTask.principalId, input.principalId),
    eq(a2aTask.tenantId, input.tenantId),
    taskWithinRetention,
  ];
  if (input.state) conditions.push(eq(a2aTask.state, input.state));
  if (input.contextId) conditions.push(eq(a2aTask.contextId, input.contextId));
  if (input.statusTimestampAfter) conditions.push(sql`${a2aTask.updatedAt} >= ${input.statusTimestampAfter}::timestamptz`);
  const page = await paginateTasks(input, conditions, client);
  const [total] = await client.select({ value: count() }).from(a2aTask).where(and(...conditions));
  return { ...page, totalSize: total?.value ?? 0 };
}

async function paginateTasks(
  input: { cursor?: string | undefined; pageSize: number },
  conditions: SQL[],
  client: typeof db | A2aTaskTransaction,
) {
  let cursorCondition;
  if (input.cursor) {
    const [id = "", updatedAt = "", extra] = input.cursor.split("/", 3);
    if (extra !== undefined || !z.uuid().safeParse(id).success || updatedAt.startsWith("0000-") ||
        !z.iso.datetime({ precision: 6 }).safeParse(updatedAt).success) {
      throw new A2aError("a2a_malformed_request", { detail: "Invalid task page token." });
    }
    cursorCondition = sql`(${a2aTask.updatedAt}, ${a2aTask.id}) < (${updatedAt}::timestamptz, ${id}::uuid)`;
  }
  const rows = await client
    .select({
      task: a2aTask,
      cursorTime: sql<string>`to_char(${a2aTask.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(a2aTask)
    .where(and(...conditions, cursorCondition))
    .orderBy(sql`${a2aTask.updatedAt} desc, ${a2aTask.id} desc`)
    .limit(input.pageSize + 1);
  const hasMore = rows.length > input.pageSize;
  const page = hasMore ? rows.slice(0, input.pageSize) : rows;
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? `${last.task.id}/${last.cursorTime}` : null;
  return { rows: page.map(({ task }) => task), nextCursor };
}


export async function lockTask(tx: A2aTaskTransaction, taskId: string): Promise<A2aTaskRow> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${taskId}, 0))`);
  const [row] = await tx.select().from(a2aTask).where(and(eq(a2aTask.id, taskId), taskWithinRetention)).for("update");
  if (!row) throw new A2aError("a2a_task_not_found", { status: 404 });
  return row;
}

/** Task head, ordered events, and the resulting push deliveries commit together. */
export async function writeTaskEvents(
  tx: A2aTaskTransaction,
  task: A2aTaskRow,
  events: NewTaskEvent[],
  patch: Partial<Pick<A2aTaskRow, "state" | "startedAt" | "cancelRequestedAt" | "interruptedAt" | "conversationId" | "failureCode" | "failureDetail">> = {},
): Promise<A2aTaskRow> {
  const state = patch.state ?? task.state;
  if (task.direction === "inbound") assertTransition(task.state, state);
  else if (!canObserveOutboundState(task.state, state)) throw new A2aError("a2a_task_state_conflict", { status: 409 });
  // Older writers sometimes inserted events one ahead of the task head.
  const cursor = events.length ? await taskEventCursor(task, tx) : task.eventSequence;
  const now = new Date();
  const rows = events.length ? await tx.insert(a2aTaskEvent).values(events.map((event, index) => ({
    ...event,
    taskId: task.id,
    sequence: cursor + index + 1,
    stateAfter: state,
    payloadHash: createHash("sha256").update(JSON.stringify(event.payload)).digest("hex"),
  }))).returning() : [];
  const [saved] = await tx.update(a2aTask).set({
    ...patch,
    stateRevision: task.stateRevision + Number(state !== task.state),
    eventSequence: cursor + rows.length,
    terminalAt: isTerminalState(state) ? now : null,
    updatedAt: now,
  }).where(and(eq(a2aTask.id, task.id), eq(a2aTask.stateRevision, task.stateRevision))).returning();
  if (!saved) throw new A2aError("a2a_task_state_conflict", { status: 409 });
  if (task.direction === "inbound" && saved.agentRunId && isTerminalState(state)) {
    await tx.update(agentRun).set({
      status: state === "completed" ? "completed" : state === "canceled" ? "aborted" : "failed",
      completedAt: now,
      ...(state === "failed" || state === "rejected" ? {
        errorCode: "a2a_execution_failed",
        errorSummary: "The inbound A2A task did not complete",
      } : {}),
    }).where(and(eq(agentRun.id, saved.agentRunId), eq(agentRun.status, "running")));
  }
  if (task.direction === "inbound" && rows.length) {
    const configs = await listPushConfigs(task, tx);
    for (const config of configs) {
      if (config.status === "active" || (config.status === "pending_verification" &&
          config.verificationChallengeExpiresAt && config.verificationChallengeExpiresAt > now)) {
        await createPushDeliveries(tx, config, rows);
      }
    }
  }
  return saved;
}

export function statusEvent(task: A2aTaskRow, state: A2aTaskState, detail?: string): NewTaskEvent {
  return {
    eventType: "status_update",
    payload: { taskId: task.localTaskId, contextId: task.contextId, state, timestamp: new Date().toISOString(),
      ...(detail ? { detail } : {}) },
  };
}

export async function scheduleTaskExecution(tx: A2aTaskTransaction, task: A2aTaskRow, cancel = false): Promise<void> {
  await tx.insert(outboxEvent).values({
    topic: cancel ? outboxTopics.a2aTaskCancelRequested : outboxTopics.a2aTaskExecuteRequested,
    aggregateType: "a2a_task",
    aggregateId: task.id,
    payload: { taskId: task.id, expectedStateRevision: String(task.stateRevision) },
  });
}

export async function scheduleOutboundTaskSync(tx: A2aTaskTransaction, task: A2aTaskRow): Promise<void> {
  await tx.insert(outboxEvent).values({
    topic: outboxTopics.a2aRemoteTaskSyncRequested,
    aggregateType: "a2a_task",
    aggregateId: task.id,
    payload: { taskId: task.id, expectedStateRevision: String(task.stateRevision) },
  });
}

/** Store final remote output under the same task lock/transaction as its status. */
export async function storeOutboundTaskOutput(
  tx: A2aTaskTransaction, task: A2aTaskRow, snapshot: OutboundTaskSnapshot,
): Promise<NewTaskEvent[]> {
  const events: NewTaskEvent[] = [];
  const provenance = { source: "remote_agent", connectionId: task.connectionId };
  if (snapshot.message) {
    await insertTaskMessage({
      taskId: task.id,
      messageId: `remote-${snapshot.message.id}`,
      contextId: task.contextId,
      role: "agent",
      direction: "outbound",
      ordinal: 2,
      partsJson: snapshot.message.parts,
      metadata: {},
      canonicalHash: contentHash(snapshot.message.parts),
      byteCount: Buffer.byteLength(JSON.stringify(snapshot.message.parts)),
      provenance,
    }, tx);
  }
  for (const artifact of snapshot.artifacts) {
    const { artifactId, name, description } = artifact;
    const partsJson = artifact.parts.map((part) => ({
      content: part.kind === "text" ? { $case: "text", value: part.text } : { $case: "data", value: part.value },
      mediaType: part.mediaType,
      filename: "",
      metadata: {},
    }));
    await upsertArtifact({
      taskId: task.id, artifactId, name, description, partsJson,
      ordinal: events.length + 1, append: false, lastChunk: true,
      contentHash: contentHash(partsJson),
      byteCount: Buffer.byteLength(JSON.stringify(partsJson)),
      provenance,
    }, tx);
    events.push({
      eventType: "artifact_update",
      payload: { taskId: task.localTaskId, contextId: task.contextId, artifact: { artifactId, name, description, parts: partsJson },
        append: false, lastChunk: true },
    });
  }
  return events;
}

export async function commitLeasedTask(input: {
  task: A2aTaskRow;
  leaseOwner: string;
  nextState: A2aTaskState;
  events: NewTaskEvent[];
  artifact?: NewTaskArtifact;
  onTransition?: (tx: A2aTaskTransaction, current: A2aTaskRow) =>
    Promise<Partial<Pick<A2aTaskRow, "conversationId" | "agentRunId">> | void>;
}): Promise<A2aTaskRow | undefined> {
  return db.transaction(async (tx) => {
    const current = await lockTask(tx, input.task.id).catch((error: unknown) => {
      if (error instanceof A2aError && error.code === "a2a_task_not_found") return undefined;
      throw error;
    });
    if (!current) return undefined;
    if (current.leaseOwner !== input.leaseOwner || current.stateRevision !== input.task.stateRevision ||
        !current.leaseExpiresAt || current.leaseExpiresAt <= new Date() || isTerminalState(current.state)) return undefined;
    if (current.cancelRequestedAt) {
      return writeTaskEvents(tx, current, [statusEvent(current, "canceled")], { state: "canceled" });
    }
    if (input.artifact) await upsertArtifact(input.artifact, tx);
    return writeTaskEvents(tx, current, input.events, {
      state: input.nextState,
      ...(await input.onTransition?.(tx, current)),
    });
  });
}

export async function taskEventCursor(task: A2aTaskRow, client: A2aTaskTransaction): Promise<number> {
  const [last] = await client.select({ sequence: a2aTaskEvent.sequence }).from(a2aTaskEvent)
    .where(eq(a2aTaskEvent.taskId, task.id)).orderBy(desc(a2aTaskEvent.sequence)).limit(1);
  return Math.max(task.eventSequence, last?.sequence ?? 0);
}

export async function leaseTask(taskId: string, leaseOwner: string, leaseExpiresAt: Date, expectedRevision?: number): Promise<A2aTaskRow | null> {
  const [row] = await db
    .update(a2aTask)
    .set({
      leaseOwner, leaseExpiresAt: sql`least(${leaseExpiresAt.toISOString()}::timestamptz, ${a2aTask.retentionExpiresAt})`,
      startedAt: sql`coalesce(${a2aTask.startedAt}, statement_timestamp())`,
    })
    .where(
      and(
        eq(a2aTask.id, taskId),
        eq(a2aTask.direction, "inbound"),
        expectedRevision === undefined ? undefined : eq(a2aTask.stateRevision, expectedRevision),
        sql`${a2aTask.state} in ('submitted', 'working')`,
        taskWithinRetention,
        sql`(${a2aTask.leaseExpiresAt} is null or ${a2aTask.leaseExpiresAt} <= statement_timestamp())`,
      ),
    )
    .returning();
  return row ?? null;
}

export async function heartbeatTaskLease(taskId: string, leaseOwner: string, leaseExpiresAt: Date) {
  const [row] = await db.update(a2aTask)
    .set({ leaseExpiresAt: sql`least(${leaseExpiresAt.toISOString()}::timestamptz, ${a2aTask.retentionExpiresAt})` })
    .where(and(eq(a2aTask.id, taskId), eq(a2aTask.leaseOwner, leaseOwner), isNull(a2aTask.terminalAt),
      taskWithinRetention, gt(a2aTask.leaseExpiresAt, sql`statement_timestamp()`)))
    .returning({ cancelRequestedAt: a2aTask.cancelRequestedAt });
  return row;
}

export async function releaseTaskLease(taskId: string, leaseOwner: string): Promise<void> {
  await db
    .update(a2aTask)
    .set({ leaseOwner: null, leaseExpiresAt: null })
    .where(and(eq(a2aTask.id, taskId), eq(a2aTask.leaseOwner, leaseOwner)));
}

export async function countActiveTasksPerPrincipal(principalId: string, tenantId: string, client: typeof db | A2aTaskTransaction = db): Promise<number> {
  const [row] = await client
    .select({ total: count() })
    .from(a2aTask)
    .where(
      and(
        eq(a2aTask.principalId, principalId),
        eq(a2aTask.tenantId, tenantId),
        isNull(a2aTask.terminalAt),
        taskWithinRetention,
      ),
    );
  return Number(row?.total ?? 0);
}

// ---------------------------------------------------------------------------
// Messages / events / artifacts
// ---------------------------------------------------------------------------

export async function insertTaskMessage(
  values: Omit<typeof a2aTaskMessage.$inferInsert, "id" | "createdAt">,
  client: typeof db | A2aTaskTransaction = db,
): Promise<A2aTaskMessageRow> {
  try {
    const [row] = await client.insert(a2aTaskMessage).values(values).returning();
    if (!row) throw new A2aError("a2a_internal_error", { status: 500 });
    return row;
  } catch (error) {
    if (error instanceof Error && /unique|duplicate/i.test(error.message)) {
      throw new A2aError("a2a_message_replay_conflict", { status: 409, cause: error });
    }
    throw error;
  }
}

export async function listTaskMessages(
  taskId: string, limit?: number, client: typeof db | A2aTaskTransaction = db,
): Promise<A2aTaskMessageRow[]> {
  const query = client.select().from(a2aTaskMessage).where(eq(a2aTaskMessage.taskId, taskId));
  if (limit === undefined) return query.orderBy(asc(a2aTaskMessage.ordinal));
  return (await query.orderBy(desc(a2aTaskMessage.ordinal)).limit(limit)).reverse();
}


export async function listTaskEventsAfter(taskId: string, afterSequence: number, limit: number): Promise<A2aTaskEventRow[]> {
  return db
    .select()
    .from(a2aTaskEvent)
    .where(and(eq(a2aTaskEvent.taskId, taskId), gt(a2aTaskEvent.sequence, afterSequence)))
    .orderBy(asc(a2aTaskEvent.sequence))
    .limit(limit);
}

export async function getTaskEventBySequence(
  taskId: string,
  sequence: number,
  client: typeof db | A2aTaskTransaction = db,
): Promise<A2aTaskEventRow | undefined> {
  return (
    await client
      .select()
      .from(a2aTaskEvent)
      .where(and(eq(a2aTaskEvent.taskId, taskId), eq(a2aTaskEvent.sequence, sequence)))
      .limit(1)
  )[0];
}

export async function upsertArtifact(
  values: NewTaskArtifact,
  client: typeof db | A2aTaskTransaction = db,
): Promise<A2aArtifactRow> {
  const [row] = await client
    .insert(a2aArtifact)
    .values(values)
    .onConflictDoUpdate({
      target: [a2aArtifact.taskId, a2aArtifact.artifactId],
      set: {
        partsJson: values.partsJson,
        append: values.append,
        lastChunk: values.lastChunk,
        contentHash: values.contentHash,
        byteCount: values.byteCount,
        updatedAt: new Date(),
      },
    })
    .returning();
  if (!row) throw new A2aError("a2a_internal_error", { status: 500 });
  return row;
}

export async function listTaskArtifacts(taskId: string, client: typeof db | A2aTaskTransaction = db): Promise<A2aArtifactRow[]> {
  return client
    .select()
    .from(a2aArtifact)
    .where(eq(a2aArtifact.taskId, taskId))
    .orderBy(asc(a2aArtifact.ordinal));
}

// ---------------------------------------------------------------------------
// Push configs / deliveries (§10.11, §10.12)
// ---------------------------------------------------------------------------

export async function insertPushConfig(
  tx: A2aTaskTransaction,
  values: Omit<typeof a2aPushConfig.$inferInsert, "id" | "createdAt" | "updatedAt">,
): Promise<A2aPushConfigRow> {
  const [row] = await tx.insert(a2aPushConfig).values(values)
    .onConflictDoNothing().returning();
  if (!row) throw new A2aError("a2a_push_config_conflict", { status: 409 });
  return row;
}


export async function listPushConfigs(task: A2aTaskRow, client: typeof db | A2aTaskTransaction = db): Promise<A2aPushConfigRow[]> {
  return client
    .select()
    .from(a2aPushConfig)
    .where(
      and(eq(a2aPushConfig.taskId, task.id), eq(a2aPushConfig.tenantId, task.tenantId),
        sql`${a2aPushConfig.principalId} is not distinct from ${task.principalId}::uuid`, isNull(a2aPushConfig.deletedAt)),
    )
    .orderBy(asc(a2aPushConfig.id));
}

export async function updatePushConfigCas(
  tx: A2aTaskTransaction,
  config: A2aPushConfigRow,
  patch: Partial<typeof a2aPushConfig.$inferInsert>,
): Promise<A2aPushConfigRow | undefined> {
  const [row] = await tx
    .update(a2aPushConfig)
    .set({ ...patch, configurationRevision: config.configurationRevision + 1, updatedAt: new Date() })
    .where(
      and(
        eq(a2aPushConfig.id, config.id),
        eq(a2aPushConfig.configurationRevision, config.configurationRevision),
        isNull(a2aPushConfig.deletedAt),
      ),
    )
    .returning();
  return row;
}

export function isDeliverableTaskEvent({ eventType }: A2aTaskEventRow): boolean {
  return eventType === "task_created" || eventType === "status_update" || eventType === "artifact_update";
}

async function createPushDeliveries(tx: A2aTaskTransaction, config: A2aPushConfigRow, events: A2aTaskEventRow[]): Promise<void> {
  const deliverable = events.filter(isDeliverableTaskEvent);
  if (!deliverable.length) return;
  const deliveries = await tx.insert(a2aPushDelivery).values(deliverable.map((event) => ({
    pushConfigId: config.id,
    taskEventSequence: event.sequence,
    payloadHash: event.payloadHash,
    attempt: 1,
    idempotencyKey: `a2a-push:${config.id}:${event.sequence}`,
    nextAttemptAt: config.status === "active" ? new Date() : null,
  }))).onConflictDoNothing().returning({ id: a2aPushDelivery.id });
  if (config.status === "active") await schedulePushDeliveries(tx, deliveries, 1, new Date());
}

export async function schedulePushDeliveries(
  tx: A2aTaskTransaction, deliveries: { id: string }[], attempt: number, availableAt: Date,
): Promise<void> {
  if (!deliveries.length) return;
  await tx.insert(outboxEvent).values(deliveries.map(({ id }) => ({
    topic: outboxTopics.a2aPushDeliverRequested,
    aggregateType: "a2a_push_delivery",
    aggregateId: id,
    payload: { deliveryId: id, expectedAttempt: attempt },
    availableAt,
  })));
}

export async function activatePushDeliveries(tx: A2aTaskTransaction, configId: string): Promise<void> {
  const now = new Date();
  const pending = await tx.update(a2aPushDelivery).set({ nextAttemptAt: now })
    .where(and(eq(a2aPushDelivery.pushConfigId, configId), eq(a2aPushDelivery.status, "pending"),
      isNull(a2aPushDelivery.nextAttemptAt))).returning({ id: a2aPushDelivery.id });
  await schedulePushDeliveries(tx, pending, 1, now);
}

export async function withDuePushDelivery(
  deliveryId: string, attempt: number,
  deliver: (delivery: A2aPushDeliveryRow, tx: A2aTaskTransaction) => Promise<void>,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(a2aPushDelivery).where(and(
      eq(a2aPushDelivery.id, deliveryId),
      isNull(a2aPushDelivery.completedAt),
      lte(a2aPushDelivery.nextAttemptAt, new Date()),
      or(
        and(eq(a2aPushDelivery.status, "pending"), eq(a2aPushDelivery.attempt, attempt)),
        and(eq(a2aPushDelivery.status, "retrying"), eq(a2aPushDelivery.attempt, attempt - 1)),
      ),
    )).for("update");
    if (row) await deliver(row, tx);
  });
}

export async function advancePushDelivery(
  tx: A2aTaskTransaction, deliveryId: string, patch: Partial<typeof a2aPushDelivery.$inferInsert>,
): Promise<void> {
  await tx.update(a2aPushDelivery).set(patch).where(eq(a2aPushDelivery.id, deliveryId));
}
