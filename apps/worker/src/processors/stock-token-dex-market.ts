import type { Job } from "bullmq";
import {
  pruneStockTokenDexCandlesJobSchema,
  refreshStockTokenDexPairsJobSchema,
  sampleStockTokenDexMarketJobSchema,
} from "@robinhood-agent/queue";
import {
  pruneStockTokenDexCandles,
  rebuildStocksOverviewCache,
  refreshStockTokenDexPairs,
  sampleStockTokenDexMarket,
} from "@robinhood-agent/chain-service";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-stock-token-dex-market" });

/**
 * DEX Screener market processor (§18-§19): a thin shell over the chain-service
 * sweeps. All DEX Screener fetches, eligibility, selection, candle writes and
 * cache rebuilds live in the reusable service. The overview cache is rebuilt
 * after every successful sweep (§23) so the unified `/stocks` payload stays
 * fresh from one source of truth.
 */
export async function processRefreshStockTokenDexPairs(job: Job<unknown>): Promise<void> {
  const input = refreshStockTokenDexPairsJobSchema.parse(job.data);
  const result = await refreshStockTokenDexPairs(input.chainId);
  if (!result.skipped) {
    await rebuildStocksOverviewCache(input.chainId).catch((error) => {
      log.error(
        { err: error, jobId: job.id, chainId: input.chainId },
        "unified Stocks overview cache rebuild failed after DEX pair discovery",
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
      apiRequests: result.apiRequests,
      pairsSeen: result.pairsSeen,
      canonicalUsdGPairs: result.canonicalUsdGPairs,
      tokensWithEligiblePair: result.tokensWithEligiblePair,
      tokensWithoutPair: result.tokensWithoutPair,
      selectedPairs: result.selectedPairs,
      pairSwitches: result.pairSwitches,
      rateLimitedRequests: result.rateLimitedRequests,
      individualFailures: result.individualFailures,
    },
    result.skipped ? "stock token DEX pair discovery skipped" : "stock token DEX pair discovery complete",
  );
}

export async function processSampleStockTokenDexMarket(job: Job<unknown>): Promise<void> {
  const input = sampleStockTokenDexMarketJobSchema.parse(job.data);
  const result = await sampleStockTokenDexMarket(input.chainId);
  if (!result.skipped) {
    await rebuildStocksOverviewCache(input.chainId).catch((error) => {
      log.error(
        { err: error, jobId: job.id, chainId: input.chainId },
        "unified Stocks overview cache rebuild failed after DEX market sample",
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
      batchRequests: result.batchRequests,
      pairsUpdated: result.pairsUpdated,
      missingSelectedPairs: result.missingSelectedPairs,
      fallbackPairRequests: result.fallbackPairRequests,
      candlesUpdated1m: result.candlesUpdated1m,
      candlesUpdated5m: result.candlesUpdated5m,
      candlesUpdated1h: result.candlesUpdated1h,
      candlesUpdated1d: result.candlesUpdated1d,
      individualFailures: result.individualFailures,
    },
    result.skipped ? "stock token DEX market sample skipped" : "stock token DEX market sample complete",
  );
}

export async function processPruneStockTokenDexCandles(job: Job<unknown>): Promise<void> {
  const input = pruneStockTokenDexCandlesJobSchema.parse(job.data);
  const result = await pruneStockTokenDexCandles(input.chainId);
  log.info(
    {
      jobId: job.id,
      chainId: input.chainId,
      skipped: result.skipped,
      reason: result.reason,
      durationMs: result.durationMs,
      pruned1m: result.pruned1m,
      pruned5m: result.pruned5m,
      pruned1h: result.pruned1h,
    },
    result.skipped ? "stock token DEX candle retention skipped" : "stock token DEX candle retention complete",
  );
}
