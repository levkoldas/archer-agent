import type { Job } from "bullmq";
import { sampleStockTokenRhjPricesJobSchema, type SampleStockTokenRhjPricesJob } from "@robinhood-agent/queue";
import { rebuildStocksOverviewCache, sampleStockTokenRhjPrices } from "@robinhood-agent/chain-service";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-stock-token-rhj-prices" });

/**
 * RHJ price sampler processor (§6, §18-§19): a thin shell over the
 * chain-service sweep. All RHJ fetches, schema validation, cache writes,
 * reference-health metrics and logs live in the reusable service. After every
 * successful sweep the unified overview cache is rebuilt (§23) so `/stocks`
 * reflects the new reference values. One dedicated worker (concurrency 1)
 * runs this queue so an extended DEX sweep can never delay the live RHJ
 * quote pipeline.
 */
export async function processSampleStockTokenRhjPrices(job: Job<SampleStockTokenRhjPricesJob>): Promise<void> {
  const input = sampleStockTokenRhjPricesJobSchema.parse(job.data);
  const result = await sampleStockTokenRhjPrices();
  if (!result.skipped) {
    await rebuildStocksOverviewCache(input.chainId).catch((error) => {
      log.error(
        { err: error, jobId: job.id, chainId: input.chainId },
        "unified Stocks overview cache rebuild failed after RHJ price sample",
      );
    });
  }
  log.info(
    {
      jobId: job.id,
      chainId: input.chainId,
      skipped: result.skipped,
      reason: result.reason,
      durationMs: result.durationMs,
      tokensSeen: result.tokensSeen,
      quotesUpdated: result.quotesUpdated,
      individualFailures: result.individualFailures,
      referenceHealthy: result.referenceHealthy,
      referenceStale: result.referenceStale,
      referenceHalted: result.referenceHalted,
      referenceUnavailable: result.referenceUnavailable,
    },
    result.skipped ? "stock token RHJ price sample skipped" : "stock token RHJ price sample complete",
  );
}
