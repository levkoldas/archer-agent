import type { Job } from "bullmq";
import { reconcileChainActionJobSchema, reconcileChainBridgeJobSchema } from "@robinhood-agent/queue";
import { reconcileBridgeIntent, reconcileChainAction } from "@robinhood-agent/chain-service";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-chain-reconciliation" });

/**
 * Chain action reconciliation (§41). Receipts are soft confirmation; L1
 * posting and Ethereum finality are tracked separately. Submission is never
 * retried by this worker — ambiguous submissions are resolved from chain
 * state before any retry decision.
 */
export async function processReconcileChainAction(job: Job<unknown>): Promise<void> {
  const input = reconcileChainActionJobSchema.parse(job.data);
  const result = await reconcileChainAction(input.userId, input.intentId, input.attemptId);
  if (!result.resolved) {
    log.warn(
      { intentId: input.intentId, attemptId: input.attemptId, attempt: job.attemptsMade + 1 },
      "chain action not yet reconcilable",
    );
    throw new Error("Chain action is not yet visible for deterministic reconciliation");
  }
  log.info(
    { intentId: input.intentId, attemptId: input.attemptId, stage: result.stage },
    "chain action reconciliation resolved",
  );
}

/** Bridge lifecycle reconciliation (§24, §41). */
export async function processReconcileChainBridge(job: Job<unknown>): Promise<void> {
  const input = reconcileChainBridgeJobSchema.parse(job.data);
  const result = await reconcileBridgeIntent(input.bridgeIntentId);
  if (!result) {
    log.warn({ bridgeIntentId: input.bridgeIntentId }, "bridge intent not found during reconciliation");
    return;
  }
  log.info(
    { bridgeIntentId: input.bridgeIntentId, status: result.status },
    "bridge reconciliation checked",
  );
}
