import { UnrecoverableError, type Job } from "bullmq";
import { reconcileOrderJobSchema, type ReconcileOrderJob } from "@robinhood-agent/queue";
import { reconcileExecutionAttempt, TradePolicyError } from "@robinhood-agent/trade-service";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-reconciliation" });

/**
 * Read-only order reconciliation (§11.4). Placement is never retried by this
 * worker; ambiguous submissions are resolved from Robinhood order history.
 */
export async function processReconcileOrder(job: Job<ReconcileOrderJob>): Promise<void> {
  const input = reconcileOrderJobSchema.parse(job.data);
  const result = await reconcileExecutionAttempt(input.userId, input.tradeIntentId, input.attemptId).catch((error: unknown) => {
    if (error instanceof TradePolicyError &&
        (error.code === "reconciliation_target_missing" || error.code === "reconciliation_identity_missing")) {
      throw new UnrecoverableError(error.message);
    }
    throw error;
  });
  if (!result.resolved) {
    if (result.state === "obsolete" || result.state === "superseded") return;
    log.warn(
      { tradeIntentId: input.tradeIntentId, attemptId: input.attemptId, attempt: job.attemptsMade + 1, state: result.state },
      "broker order outcome not yet confirmed during reconciliation",
    );
    throw new Error("Robinhood has not yet confirmed the order outcome");
  }
  log.info(
    {
      tradeIntentId: input.tradeIntentId,
      attemptId: input.attemptId,
      state: result.state,
      intentStatus: result.intentStatus,
    },
    "trade reconciliation resolved",
  );
}
