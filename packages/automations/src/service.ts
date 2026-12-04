import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { getNextMillis, type JobSchedulerJson, type JobsOptions, type Queue } from "bullmq";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, resolveRhjStockTokenBySymbol, schema, STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { automationSchedulerKey, evaluateAutomationJobSchema, getQueue, jobNames, queueNames } from "@robinhood-agent/queue";
import { Conflict, NotFound, ValidationFailed } from "@robinhood-agent/shared";
import { automationDefinitionSchema, type AutomationDefinition } from "./definitions.js";
import { parseAutomationDefinition } from "./parser.js";

const log = createLogger({ component: "automations" });

export type AutomationRow = typeof schema.automation.$inferSelect;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type MutableStatus = "active" | "paused" | "disabled";

export const evaluationRetryOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 10_000 },
} satisfies JobsOptions;

export async function readAutomationClock(tx: Transaction): Promise<Date> {
  const { rows: [clock] } = await tx.execute<{ now: string }>(sql`select clock_timestamp()::text as now`);
  if (!clock) throw new Error("Unable to read the automation database clock");
  return new Date(clock.now);
}

function repeatOptionsFor(definition: AutomationDefinition) {
  if ("evaluationIntervalSeconds" in definition) return { every: definition.evaluationIntervalSeconds * 1000 };
  const { schedule } = definition;
  return schedule.kind === "cron" ? { pattern: schedule.pattern, tz: schedule.timezone } : { every: schedule.every };
}

export function nextEvaluationTime(definition: AutomationDefinition, from: Date, previous?: Date): Date {
  const repeat = repeatOptionsFor(definition);
  const after = Math.max(from.getTime(), previous?.getTime() ?? from.getTime());
  if (repeat.every !== undefined) {
    const anchor = previous?.getTime() ?? after;
    return new Date(anchor + (Math.floor((after - anchor) / repeat.every) + 1) * repeat.every);
  }
  const next = getNextMillis(after, repeat);
  if (next === undefined) throw new ValidationFailed("Automation schedule has no next evaluation");
  return new Date(next);
}

function ownedAutomation(tx: Transaction, userId: string, id: string) {
  return tx.select().from(schema.automation)
    .where(and(eq(schema.automation.id, id), eq(schema.automation.userId, userId)))
    .for("update").then(([record]) => {
      if (!record) throw new NotFound("Automation was not found");
      return record;
    });
}

async function validateDefinition(input: AutomationDefinition): Promise<AutomationDefinition> {
  const definition = automationDefinitionSchema.parse(input);
  if (definition.type === "chain_price_condition" &&
      !(await resolveRhjStockTokenBySymbol(STOCK_TOKEN_CHAIN_ID, definition.symbol))) {
    throw new ValidationFailed("Chain price conditions require a supported Robinhood Stock Token symbol");
  }
  return definition;
}

function assertDefinitionEditable(status: AutomationRow["status"]): void {
  if (status !== "active" && status !== "paused" && status !== "error") {
    throw new Conflict("The definition of this automation can no longer be changed");
  }
}

function invalidateEvaluations(tx: Transaction, ids: string[], now: Date) {
  return tx.update(schema.automationRun).set({
    status: "skipped", evaluatedAt: now, errorSummary: "Automation changed before this evaluation could trigger",
  }).where(and(inArray(schema.automationRun.automationId, ids), inArray(schema.automationRun.status, ["pending", "evaluating"])));
}

export async function markAutomationDefinitionError(tx: Transaction, id: string, now: Date): Promise<void> {
  await tx.update(schema.automation).set({ status: "error", nextEvaluationAt: null, updatedAt: now })
    .where(eq(schema.automation.id, id));
  await invalidateEvaluations(tx, [id], now);
}

export async function createAutomation(
  userId: string,
  input: { name: string; definition: AutomationDefinition },
): Promise<AutomationRow> {
  const definition = await validateDefinition(input.definition);
  const id = randomUUID();
  const created = await db.transaction(async (tx) => {
    const [row] = await tx.insert(schema.automation).values({
      id,
      userId,
      name: input.name,
      status: "active",
      definitionType: definition.type,
      definition,
      schedulerKey: automationSchedulerKey(id),
      nextEvaluationAt: nextEvaluationTime(definition, await readAutomationClock(tx)),
    }).returning();
    if (!row) throw new Error("Unable to create automation");
    await tx.insert(schema.automationVersion).values({ automationId: id, version: 1, definition, createdByUserId: userId });
    await tx.insert(schema.auditEvent).values({
      userId, actorType: "user", eventType: "automation.created", entityType: "automation", entityId: id,
      metadataRedacted: { definitionType: definition.type, version: 1 },
    });
    return row;
  });
  await syncAfterMutation(id);
  return created;
}

export async function updateAutomation(
  userId: string,
  automationId: string,
  input: { name?: string; definition?: AutomationDefinition; naturalLanguage?: string },
): Promise<AutomationRow> {
  let replacement = input.definition;
  if (input.naturalLanguage !== undefined) {
    if (replacement) throw new ValidationFailed("Provide exactly one automation definition");
    const current = await getAutomation(userId, automationId);
    if (!current) throw new NotFound("Automation was not found");
    assertDefinitionEditable(current.status);
    replacement = await parseAutomationDefinition(input.naturalLanguage);
  }
  const validated = replacement === undefined ? undefined : await validateDefinition(replacement);
  const updated = await db.transaction(async (tx) => {
    const current = await ownedAutomation(tx, userId, automationId);
    if (validated) assertDefinitionEditable(current.status);
    const definition = validated && !isDeepStrictEqual(current.definition, validated) ? validated : undefined;
    const name = input.name !== current.name ? input.name : undefined;
    if (name === undefined && !definition) return { row: current, scheduleChanged: false };
    const now = await readAutomationClock(tx);
    const version = current.currentVersion + (definition ? 1 : 0);
    const [row] = await tx.update(schema.automation).set({
      ...(name === undefined ? {} : { name }),
      ...(definition ? {
        definition,
        definitionType: definition.type,
        currentVersion: version,
        nextEvaluationAt: current.status === "active" ? nextEvaluationTime(definition, now) : null,
      } : {}),
      updatedAt: now,
    }).where(eq(schema.automation.id, automationId)).returning();
    if (!row) throw new Error("Unable to update automation");
    if (definition) {
      await invalidateEvaluations(tx, [automationId], now);
      await tx.insert(schema.automationVersion).values({ automationId, version, definition, createdByUserId: userId });
    }
    await tx.insert(schema.auditEvent).values({
      userId, actorType: "user", eventType: "automation.updated", entityType: "automation", entityId: automationId,
      metadataRedacted: { version },
    });
    return { row, scheduleChanged: definition !== undefined };
  });
  if (updated.scheduleChanged) await syncAfterMutation(automationId);
  return updated.row;
}

export async function setAutomationStatus(userId: string, automationId: string, status: MutableStatus): Promise<AutomationRow> {
  const updated = await db.transaction(async (tx) => {
    const current = await ownedAutomation(tx, userId, automationId);
    if (current.status === status) return current;
    if (status === "paused" && current.status !== "active") throw new Conflict("Only an active automation can be paused");
    if (status === "active" && current.status !== "paused" && current.status !== "error") {
      throw new Conflict("Only a paused or corrected automation can be resumed");
    }
    const parsed = status === "active" ? automationDefinitionSchema.safeParse(current.definition) : undefined;
    if (parsed && (!parsed.success || parsed.data.type !== current.definitionType)) {
      throw new Conflict("Correct the automation definition before resuming");
    }
    const definition = parsed?.data;
    const now = await readAutomationClock(tx);
    // A resume starts a fresh generation even when the definition is unchanged.
    const version = current.currentVersion + (definition ? 1 : 0);
    const [row] = await tx.update(schema.automation).set({
      status,
      currentVersion: version,
      nextEvaluationAt: definition ? nextEvaluationTime(definition, now) : null,
      updatedAt: now,
    }).where(eq(schema.automation.id, automationId)).returning();
    if (!row) throw new Error("Unable to change automation status");
    await invalidateEvaluations(tx, [automationId], now);
    if (definition) {
      await tx.insert(schema.automationVersion).values({ automationId, version, definition, createdByUserId: userId });
    }
    await tx.insert(schema.auditEvent).values({
      userId, actorType: "user", eventType: "automation.status_changed", entityType: "automation", entityId: automationId,
      metadataRedacted: { status, version },
    });
    return row;
  });
  await syncAfterMutation(automationId);
  return updated;
}

/** Called in the brokerage revocation transaction; BullMQ reconciliation removes the wakeups. */
export async function disableBrokerageAutomations(tx: Transaction, userId: string): Promise<number> {
  const now = new Date();
  const disabled = await tx.update(schema.automation)
    .set({ status: "disabled", nextEvaluationAt: null, updatedAt: now })
    .where(and(
      eq(schema.automation.userId, userId),
      inArray(schema.automation.definitionType, ["scheduled_order", "price_condition"]),
      inArray(schema.automation.status, ["active", "paused", "error"]),
    ))
    .returning({ id: schema.automation.id, version: schema.automation.currentVersion });
  if (!disabled.length) return 0;
  await invalidateEvaluations(tx, disabled.map(({ id }) => id), now);
  await tx.insert(schema.auditEvent).values(disabled.map(({ id, version }) => ({
    userId, actorType: "user" as const, eventType: "automation.status_changed", entityType: "automation", entityId: id,
    metadataRedacted: { status: "disabled", version, reason: "brokerage_disconnected" },
  })));
  return disabled.length;
}

export async function listAutomations(userId: string) {
  return db.select().from(schema.automation).where(eq(schema.automation.userId, userId))
    .orderBy(desc(schema.automation.updatedAt));
}

export async function getAutomation(userId: string, automationId: string) {
  const [row] = await db.select().from(schema.automation)
    .where(and(eq(schema.automation.id, automationId), eq(schema.automation.userId, userId))).limit(1);
  return row ?? null;
}

export async function listAutomationRuns(userId: string, automationId: string, limit = 50) {
  return db.select({
    id: schema.automationRun.id,
    status: schema.automationRun.status,
    observedValue: schema.automationRun.observedValue,
    evaluatedAt: schema.automationRun.evaluatedAt,
    hasError: sql<boolean>`${schema.automationRun.errorSummary} is not null`,
  }).from(schema.automationRun)
    .innerJoin(schema.automation, eq(schema.automationRun.automationId, schema.automation.id))
    .where(and(eq(schema.automation.userId, userId), eq(schema.automationRun.automationId, automationId)))
    .orderBy(desc(schema.automationRun.scheduledFor)).limit(Math.min(Math.max(limit, 1), 200));
}

async function hasScheduledWakeup(queue: Queue, existing: JobSchedulerJson): Promise<boolean> {
  if (existing.next === undefined) return false;
  const state = await queue.getJobState(`repeat:${existing.key}:${existing.next}`);
  if (state !== "unknown" && state !== "completed" && state !== "failed") return true;
  // A worker may have produced the successor after the scheduler snapshot.
  const current = await queue.getJobScheduler(existing.key);
  return current !== undefined && current.next !== existing.next;
}

async function syncScheduler(tx: Transaction, record: AutomationRow) {
  const queue = getQueue(queueNames.automationEvaluation);
  const existing = await queue.getJobScheduler(record.schedulerKey);
  if (record.status !== "active") {
    return existing && await queue.removeJobScheduler(record.schedulerKey) ? "removed" : null;
  }
  const definition = automationDefinitionSchema.safeParse(record.definition);
  if (!definition.success || definition.data.type !== record.definitionType) {
    log.warn({ automationId: record.id, definitionType: record.definitionType }, "automation definition is invalid or unsupported");
    await markAutomationDefinitionError(tx, record.id, await readAutomationClock(tx));
    return existing && await queue.removeJobScheduler(record.schedulerKey) ? "removed" : null;
  }
  let next = record.nextEvaluationAt;
  if (!next) {
    next = nextEvaluationTime(definition.data, await readAutomationClock(tx));
    await tx.update(schema.automation).set({ nextEvaluationAt: next }).where(eq(schema.automation.id, record.id));
  }
  const repeat = repeatOptionsFor(definition.data);
  const phaseMatches = repeat.every === undefined || existing?.next !== undefined &&
    (existing.offset ?? 0) === next.getTime() % repeat.every && existing.next % repeat.every === (existing.offset ?? 0);
  const template = existing ? evaluateAutomationJobSchema.safeParse(existing.template?.data) : undefined;
  if (existing?.name === jobNames.evaluateAutomation && template?.success && template.data.automationId === record.id &&
      existing.every === repeat.every && existing.pattern === repeat.pattern && existing.tz === repeat.tz &&
      phaseMatches && await hasScheduledWakeup(queue, existing)) return null;
  // Removing first is necessary to replace the interval phase: an upsert
  // with unchanged `every` would otherwise keep the old delayed slot.
  if (existing) await queue.removeJobScheduler(record.schedulerKey);
  let schedule: Parameters<Queue["upsertJobScheduler"]>[1] = repeat;
  if (repeat.every) {
    const now = await readAutomationClock(tx);
    schedule = {
      every: repeat.every, offset: next.getTime() % repeat.every,
      startDate: next > now ? next : nextEvaluationTime(definition.data, now, next),
    };
  }
  await queue.upsertJobScheduler(record.schedulerKey, schedule, {
    name: jobNames.evaluateAutomation,
    data: { automationId: record.id },
    opts: {
      ...evaluationRetryOptions,
      removeOnComplete: { age: 86_400, count: 2_000 },
      removeOnFail: { age: 604_800, count: 5_000 },
    },
  });
  return "created";
}

async function syncAfterMutation(id: string): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [record] = await tx.select().from(schema.automation).where(eq(schema.automation.id, id)).for("update");
      if (record) await syncScheduler(tx, record);
    });
  } catch (error) {
    // Postgres already committed. Periodic reconciliation repairs the queue
    // mirror; returning a failed mutation here would encourage duplicate creates.
    log.error({ err: error, automationId: id }, "automation scheduler synchronization failed after commit");
  }
}

/** Reconcile all available scheduler rows, deferring contended rows to the next sweep. */
export async function reconcileAutomationSchedulers(): Promise<{ created: number; removed: number }> {
  const queue = getQueue(queueNames.automationEvaluation);
  const active = await db.select({ id: schema.automation.id, key: schema.automation.schedulerKey }).from(schema.automation)
    .where(eq(schema.automation.status, "active"));
  const candidates = new Map<string, string | undefined>();
  for (const { key } of await queue.getJobSchedulers(0, -1, true)) {
    if (key.startsWith("automation:")) candidates.set(key, undefined);
  }
  for (const { id, key } of active) candidates.set(key, id);
  const failures: unknown[] = [];
  let created = 0;
  let removed = 0;
  for (const [key, id] of candidates) {
    try {
      const result = await db.transaction(async (tx) => {
        const automation = schema.automation;
        const match = id === undefined ? eq(automation.schedulerKey, key) : eq(automation.id, id);
        const [record] = await tx.select().from(automation).where(match).for("update", { skipLocked: true });
        if (record) return syncScheduler(tx, record);
        if (id !== undefined) return null;
        // SKIP LOCKED alone cannot distinguish an orphan from a contended row.
        const [present] = await tx.select({ id: automation.id }).from(automation).where(match);
        if (present) return null;
        return await queue.removeJobScheduler(key) ? "removed" : null;
      });
      if (result === "created") created += 1;
      if (result === "removed") removed += 1;
    } catch (error) {
      failures.push(error);
      log.error({ err: error, schedulerKey: key }, "automation scheduler reconciliation failed");
    }
  }
  if (failures.length) throw new AggregateError(failures, "Automation scheduler reconciliation failed");
  return { created, removed };
}
