import { and, eq, isNull, lte, not, notInArray, or, sql } from "drizzle-orm";
import type { Job } from "bullmq";
import { db, schema, writeNotification } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { automationEvaluationJobId, getQueue, jobNames, queueNames } from "@robinhood-agent/queue";
import { PolicyDenied } from "@robinhood-agent/shared";
import { createTradeIntent, executeApprovedTrade, previewTradeIntent, TradePolicyError } from "@robinhood-agent/trade-service";
import { automationDefinitionSchema, isChainAutomationDefinition, type AutomationDefinition } from "./definitions.js";
import { isBrokerageUnavailable, observeQuote, readAutomationPrice } from "./evaluation.js";
import { evaluationRetryOptions, markAutomationDefinitionError, nextEvaluationTime, readAutomationClock } from "./service.js";

const log = createLogger({ component: "automation-evaluation" });
const EVALUATION_TIMEOUT_MS = 5 * 60_000;
const evaluationClaimExpired = sql<boolean>`${schema.automationRun.createdAt} <= clock_timestamp() - ${EVALUATION_TIMEOUT_MS}::int * interval '1 millisecond'`;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

type AutomationEvaluationSlot = {
  automationId: string;
  userId: string;
  version: number;
  scheduledFor: Date;
  definition: AutomationDefinition;
};

export type ClaimedAutomationEvaluation = AutomationEvaluationSlot & { runId: string };

export type AutomationEvaluationOutcome = {
  status: "triggered" | "skipped" | "failed";
  observedValue?: string | null;
  tradeIntentId?: string;
  error?: string;
};

export type AutomationObservationOutcome = Omit<AutomationEvaluationOutcome, "status" | "tradeIntentId"> & {
  status: "skipped" | "failed";
};

function completesAutomation(definition: AutomationDefinition, status: string): boolean {
  return status === "triggered" && "oneShot" in definition && definition.oneShot;
}

/**
 * Accept only the slot bound to this evaluation job. Price observations
 * happen before the effect claim so a read outage can retry safely.
 */
export async function findAutomationEvaluationSlot(
  automationId: string,
  tick: Date,
  domain: "brokerage" | "chain",
): Promise<AutomationEvaluationSlot | null> {
  return db.transaction(async (tx) => {
    const automation = schema.automation;
    const [record] = await tx.select().from(automation).where(and(
      eq(automation.id, automationId), eq(automation.status, "active"),
      eq(automation.nextEvaluationAt, tick), lte(automation.nextEvaluationAt, sql`statement_timestamp()`),
    )).for("update");
    if (!record?.nextEvaluationAt) return null;
    const scheduledFor = record.nextEvaluationAt;
    const parsed = automationDefinitionSchema.safeParse(record.definition);
    if (!parsed.success || parsed.data.type !== record.definitionType) {
      await markAutomationDefinitionError(tx, automationId, await readAutomationClock(tx));
      log.warn({ automationId, definitionType: record.definitionType }, "automation definition is invalid or unsupported");
      return null;
    }
    const definition = parsed.data;
    if (isChainAutomationDefinition(definition) !== (domain === "chain")) return null;
    const run = schema.automationRun;
    const [previous] = await tx.select({
      id: run.id, version: run.automationVersion, status: run.status, evaluatedAt: run.evaluatedAt,
      expired: evaluationClaimExpired,
    }).from(run).where(and(eq(run.automationId, automationId), eq(run.scheduledFor, scheduledFor)));
    if (!previous) return { automationId, userId: record.userId, version: record.currentVersion, scheduledFor, definition };

    if ((previous.status === "evaluating" || previous.status === "pending") && !previous.expired) return null;
    const now = await readAutomationClock(tx);
    let evaluatedAt = previous.evaluatedAt ?? now;
    if (previous.status === "evaluating" || previous.status === "pending") {
      evaluatedAt = now;
      // An interrupted effect claim is never reopened, even on a BullMQ retry.
      await tx.update(run).set({
        status: "failed", evaluatedAt: now, errorSummary: "Evaluation was interrupted; its action was not retried",
      }).where(eq(run.id, previous.id));
    }
    const completed = previous.version === record.currentVersion && completesAutomation(definition, previous.status);
    await tx.update(schema.automation).set({
      ...(completed ? { status: "completed" } : {}),
      lastEvaluatedAt: record.lastEvaluatedAt && record.lastEvaluatedAt > evaluatedAt ? record.lastEvaluatedAt : evaluatedAt,
      nextEvaluationAt: completed ? null : nextEvaluationTime(definition, now, scheduledFor),
      updatedAt: now,
    }).where(eq(schema.automation.id, automationId));
    return null;
  });
}

export async function claimAutomationEvaluation(slot: AutomationEvaluationSlot): Promise<ClaimedAutomationEvaluation | null> {
  return db.transaction(async (tx) => {
    if (!(await lockAutomationEvaluation(tx, slot))) return null;
    const run = schema.automationRun;
    const [claimed] = await tx.insert(run).values({
      automationId: slot.automationId, automationVersion: slot.version, scheduledFor: slot.scheduledFor, status: "evaluating",
      // The claim starts after taking the row lock, not when the transaction starts waiting for it.
      createdAt: sql`clock_timestamp()`,
    }).onConflictDoNothing({ target: [run.automationId, run.scheduledFor] }).returning({ id: run.id });
    return claimed ? { ...slot, runId: claimed.id } : null;
  });
}

/** Locks the parent first; lifecycle mutations and authorization use the same row lock. */
async function lockAutomationEvaluation(tx: Transaction, slot: AutomationEvaluationSlot): Promise<boolean> {
  const [record] = await tx.select({ status: schema.automation.status, version: schema.automation.currentVersion,
    due: schema.automation.nextEvaluationAt }).from(schema.automation)
    .where(eq(schema.automation.id, slot.automationId)).for("update");
  return record?.status === "active" && record.version === slot.version && record.due?.getTime() === slot.scheduledFor.getTime();
}

async function advanceAutomation(tx: Transaction, slot: AutomationEvaluationSlot, result: AutomationEvaluationOutcome, now: Date) {
  const completed = completesAutomation(slot.definition, result.status);
  await tx.update(schema.automation).set({
    ...(completed ? { status: "completed" } : {}), lastEvaluatedAt: now,
    nextEvaluationAt: completed ? null : nextEvaluationTime(slot.definition, now, slot.scheduledFor), updatedAt: now,
  }).where(eq(schema.automation.id, slot.automationId));
}

/** A non-triggering observation needs no effect claim, even if its transaction has to retry. */
export async function recordAutomationObservation(
  slot: AutomationEvaluationSlot,
  result: AutomationObservationOutcome,
): Promise<AutomationObservationOutcome> {
  return db.transaction(async (tx) => {
    if (!(await lockAutomationEvaluation(tx, slot))) return { status: "skipped" };
    const now = await readAutomationClock(tx);
    const run = schema.automationRun;
    const [recorded] = await tx.insert(run).values({
      automationId: slot.automationId, automationVersion: slot.version, scheduledFor: slot.scheduledFor,
      status: result.status, observedValue: result.observedValue ?? null,
      evaluatedAt: now, errorSummary: result.error?.slice(0, 500) ?? null,
    }).onConflictDoNothing({ target: [run.automationId, run.scheduledFor] }).returning({ id: run.id });
    if (!recorded) return { status: "skipped" };
    await advanceAutomation(tx, slot, result, now);
    return result;
  });
}

/** Commit the outcome and any user notice within the caller's transaction. */
export async function finishAutomationEvaluation(
  tx: Transaction,
  claim: ClaimedAutomationEvaluation,
  result: AutomationEvaluationOutcome,
): Promise<boolean> {
  if (!(await lockAutomationEvaluation(tx, claim))) return false;
  const now = await readAutomationClock(tx);
  const run = schema.automationRun;
  const [finished] = await tx.update(run).set({
    status: result.status, observedValue: result.observedValue ?? null,
    ...(result.tradeIntentId ? { tradeIntentId: result.tradeIntentId } : {}),
    evaluatedAt: now, errorSummary: result.error?.slice(0, 500) ?? null,
  }).where(and(
    eq(run.id, claim.runId), eq(run.automationId, claim.automationId), eq(run.automationVersion, claim.version),
    eq(run.scheduledFor, claim.scheduledFor), eq(run.status, "evaluating"),
    result.status === "triggered" ? not(evaluationClaimExpired) : undefined,
  )).returning({ id: run.id });
  if (!finished) return false;
  await advanceAutomation(tx, claim, result, now);
  if (result.status === "triggered") await writeNotification(tx, claim.userId, "automation_triggered");
  return true;
}

export async function runAutomationEvaluation(automationId: string, tick: Date, mayRetry: boolean): Promise<AutomationEvaluationOutcome> {
  const slot = await findAutomationEvaluationSlot(automationId, tick, "brokerage");
  if (!slot || isChainAutomationDefinition(slot.definition)) return { status: "skipped" };
  const definition = slot.definition;
  const observation = definition.type === "price_condition"
    ? await readAutomationPrice(() => observeQuote(slot.userId, definition), definition, mayRetry)
    : null;
  if (observation?.type === "outcome") return recordAutomationObservation(slot, observation.outcome);
  const claim = await claimAutomationEvaluation(slot);
  if (!claim) return { status: "skipped" };
  let result: AutomationEvaluationOutcome;
  const observedValue = observation?.type === "met" ? observation.observedValue : null;
  let tradeIntentId: string | undefined;
  try {
    const intent = await createTradeIntent(claim.userId, definition.action, { source: "automation", automationRunId: claim.runId });
    tradeIntentId = intent.id;
    const triggered: AutomationEvaluationOutcome = { status: "triggered", tradeIntentId, observedValue };
    const authorize = async (tx: Transaction) => {
      if (!(await finishAutomationEvaluation(tx, claim, triggered))) {
        throw new TradePolicyError("Automation changed before the trade could be triggered", "automation_changed");
      }
    };
    const reviewed = await previewTradeIntent(claim.userId, intent.id, undefined, authorize);
    if (reviewed.status === "approved") {
      if (!reviewed.previewHash) throw new TradePolicyError("Approved trade has no preview hash", "invalid_state");
      const execution = await executeApprovedTrade(claim.userId, intent.id, reviewed.previewHash, undefined, authorize);
      if (execution.submitted && execution.ambiguous) {
        log.warn({ tradeIntentId }, "automation submission ambiguous; do not resubmit");
      }
    }
    return triggered;
  } catch (error) {
    const denied = error instanceof TradePolicyError || error instanceof PolicyDenied || isBrokerageUnavailable(error);
    if (!denied) log.error({ err: error, automationId, tradeIntentId }, "automation evaluation failed");
    result = {
      status: denied ? "skipped" : "failed", observedValue,
      ...(tradeIntentId ? { tradeIntentId } : {}), error: error instanceof Error ? error.message : String(error),
    };
  }
  if (!(await db.transaction((tx) => finishAutomationEvaluation(tx, claim, result)))) {
    // A transport or persistence error after the execution attempt committed
    // does not undo the trigger. Preserve the order lifecycle's actual result.
    const [run] = await db.select({ status: schema.automationRun.status, tradeIntentId: schema.automationRun.tradeIntentId })
      .from(schema.automationRun).where(eq(schema.automationRun.id, claim.runId));
    return run?.status === "triggered" && run.tradeIntentId
      ? { status: "triggered", tradeIntentId: run.tradeIntentId, observedValue }
      : { status: "skipped" };
  }
  return result;
}

function automationEvaluationJob(automationId: string, due: Date) {
  return {
    name: jobNames.evaluateAutomation,
    data: { automationId },
    opts: {
      jobId: automationEvaluationJobId(automationId, due.toISOString()), timestamp: due.getTime(),
      ...evaluationRetryOptions, removeOnComplete: true, removeOnFail: { age: 604_800, count: 5_000 },
    },
  };
}

async function rearmTerminalEvaluation(job: Job): Promise<void> {
  const state = await job.getState();
  if (state !== "completed" && state !== "failed") return;
  // A retained terminal job reserves the slot's ID. Reprocess it without
  // resetting its attempt counters; exhausted jobs only repair the DB cursor.
  try {
    await job.retry(state);
  } catch (error) {
    // BullMQ checks the expected state atomically; another recovery may have won.
    if (await job.getState() === state) throw error;
  }
}

/** Scheduler wakeups and overdue recovery share one job and retry budget per slot. */
export async function enqueueAutomationEvaluation(automationId: string, due: Date): Promise<void> {
  const { name, data, opts } = automationEvaluationJob(automationId, due);
  await rearmTerminalEvaluation(await getQueue(queueNames.automationEvaluation).add(name, data, opts));
}

/** Restore the canonical job for each recoverable overdue slot without disturbing work in flight. */
export async function enqueueOverdueEvaluations(): Promise<number> {
  const automation = schema.automation;
  const run = schema.automationRun;
  const overdue = await db.select({ id: automation.id, due: automation.nextEvaluationAt })
    .from(automation)
    .leftJoin(run, and(eq(run.automationId, automation.id), eq(run.scheduledFor, automation.nextEvaluationAt)))
    .where(and(
      eq(automation.status, "active"), lte(automation.nextEvaluationAt, sql`statement_timestamp()`),
      or(isNull(run.id), notInArray(run.status, ["pending", "evaluating"]), evaluationClaimExpired),
    ));
  const queue = getQueue(queueNames.automationEvaluation);
  let enqueued = 0;
  const failures: unknown[] = [];
  for (let offset = 0; offset < overdue.length; offset += 250) {
    const jobs = overdue.slice(offset, offset + 250).flatMap(({ id, due }) =>
      due ? [automationEvaluationJob(id, due)] : []);
    const queued = await queue.addBulk(jobs);
    const recovered = await Promise.allSettled(queued.map(rearmTerminalEvaluation));
    for (const result of recovered) {
      if (result.status === "rejected") failures.push(result.reason);
    }
    enqueued += jobs.length;
  }
  if (failures.length) throw new AggregateError(failures, "Automation evaluation recovery failed");
  return enqueued;
}
