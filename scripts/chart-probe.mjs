import { STOCK_TOKEN_CHAIN_ID, getStockTokenOracleRegistrySummary, getActiveStockTokensWithOracles } from "../packages/db/dist/index.js";
import { buildStocksOverviewPayload, getStockTokenChartPayload } from "../packages/chain-service/dist/index.js";
import { getCacheRedis } from "../packages/queue/dist/index.js";

function summarize(error) {
  const cause = error?.cause;
  return {
    name: error?.name,
    message: error?.message,
    causeMessage: cause?.message,
    code: error?.code ?? cause?.code,
  };
}

try {
  const redis = getCacheRedis();
  const pong = await redis.ping();
  console.log("redis_ping", pong);
} catch (error) {
  console.log("redis_fail", summarize(error));
}

try {
  const [registry, assets] = await Promise.all([
    getStockTokenOracleRegistrySummary(STOCK_TOKEN_CHAIN_ID),
    getActiveStockTokensWithOracles(STOCK_TOKEN_CHAIN_ID),
  ]);
  console.log("oracle_registry", registry);
  console.log("active_tokens", assets.length, "with_feed", assets.filter((asset) => asset.feedAddress).length);
} catch (error) {
  console.log("registry_fail", summarize(error));
}

try {
  const overview = await buildStocksOverviewPayload(STOCK_TOKEN_CHAIN_ID);
  const tokens = overview?.tokens ?? overview?.rows ?? overview?.items;
  console.log("overview_keys", Object.keys(overview ?? {}));
  console.log("overview_count", Array.isArray(tokens) ? tokens.length : null);
  if (Array.isArray(tokens) && tokens[0]) {
    console.log("overview_sample", {
      symbol: tokens[0].symbol,
      priceUsd: tokens[0].priceUsd,
      health: tokens[0].health,
    });
  }
} catch (error) {
  console.log("overview_fail", summarize(error));
}

try {
  const chart = await getStockTokenChartPayload(STOCK_TOKEN_CHAIN_ID, "AAPL", "1d");
  console.log("chart", {
    found: Boolean(chart),
    symbol: chart?.symbol,
    source: chart?.source,
    health: chart?.health,
    lastUpdatedAt: chart?.lastUpdatedAt,
    candles: chart?.candles?.length ?? 0,
    first: chart?.candles?.[0] ?? null,
  });
} catch (error) {
  console.log("chart_fail", summarize(error));
}

process.exit(0);
