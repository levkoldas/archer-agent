import type { Job } from "bullmq";
import { evaluateChainAutomation } from "@robinhood-agent/chain-service";
import {
  enqueueAutomationEvaluation, findAutomationEvaluationSlot, recordAutomationObservation, runAutomationEvaluation,
} from "@robinhood-agent/automations";
import { automationEvaluationJobId, evaluateAutomationJobSchema, type EvaluateAutomationJob } from "@robinhood-agent/queue";
import { db, schema } from "@robinhood-agent/db";
import { eq, sql } from "drizzle-orm";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-automation" });

/**
 * Scheduler jobs are wakeups (§12.3, §40). Only the job keyed to the exact
 * PostgreSQL slot evaluates it, whether submitted by a wakeup or recovery.
 */
export async function processEvaluateAutomation(job: Job<EvaluateAutomationJob>): Promise<void> {
  const input = evaluateAutomationJobSchema.parse(job.data);
  const record = (
    await db.select({
      type: schema.automation.definitionType,
      status: schema.automation.status,
      due: schema.automation.nextEvaluationAt,
      schedulerKey: schema.automation.schedulerKey,
      isDue: sql<boolean | null>`${schema.automation.nextEvaluationAt} <= statement_timestamp()`,
    }).from(schema.automation)
      .where(eq(schema.automation.id, input.automationId)).limit(1)
  )[0];
  if (!record) {
    log.warn({ automationId: input.automationId }, "automation record not found");
    return;
  }
  const { id, repeatJobKey, timestamp } = job;
  if (repeatJobKey) {
    if (repeatJobKey === record.schedulerKey && record.status === "active" && record.due && record.isDue) {
      await enqueueAutomationEvaluation(input.automationId, record.due);
    }
    return;
  }
  const tick = new Date(timestamp);
  if (!Number.isFinite(tick.getTime()) || id !== automationEvaluationJobId(input.automationId, tick.toISOString())) {
    log.warn({ automationId: input.automationId, jobId: id }, "ignoring noncanonical automation evaluation job");
    return;
  }
  const domain = record.type === "scheduled_order" || record.type === "price_condition" ? "brokerage" : "chain";
  const attempts = Math.max(1, job.opts.attempts ?? 1);
  if (job.attemptsMade >= attempts) {
    const slot = await findAutomationEvaluationSlot(input.automationId, tick, domain);
    if (slot) {
      await recordAutomationObservation(slot, {
        status: "failed", error: "Evaluation retries were exhausted before the outcome could be recorded",
      });
    }
    return;
  }
  const mayRetry = job.attemptsMade + 1 < attempts;
  if (domain === "chain") {
    const result = await evaluateChainAutomation(input.automationId, tick, mayRetry);
    log.info(
      { automationId: input.automationId, status: result.status },
      "chain automation evaluated",
    );
    return;
  }
  const result = await runAutomationEvaluation(input.automationId, tick, mayRetry);
  log.info(
    {
      automationId: input.automationId,
      jobId: job.id,
      status: result.status,
      tradeIntentId: result.tradeIntentId ?? null,
    },
    "automation evaluated",
  );
}
