import { z } from "zod";
const nullable = z.string().nullable();
const timestamp = z.iso.datetime().nullable();
export const stockTokenDexCandleSchema = z.object({ time: z.number().int(), open: z.string(), high: z.string(), low: z.string(), close: z.string() }).strict();
export const stockTokenDexChartResponseSchema = z.object({
  symbol: z.string(), tokenAddress: z.string(), chainId: z.number().int(), observedAt: timestamp,
  provider: z.literal("dexscreener"), semantics: z.literal("dex_execution_market_price"),
  status: z.enum(["ready", "no_pair", "stale", "unavailable"]),
  pair: z.object({ pairId: z.string(), dexId: nullable, pairUrl: nullable, liquidityUsd: nullable, volume24hUsd: nullable }).strict().nullable(),
  embedUrl: nullable,
  localFallback: z.object({ semantics: z.literal("sampled_dexscreener_execution_price"), interval: z.enum(["1m", "5m", "1h", "1d"]), observedAt: timestamp, candles: z.array(stockTokenDexCandleSchema).max(1000) }).strict(),
}).strict();
export const stockTokenOverviewRowSchema = z.object({
  symbol: z.string(), name: z.string(), logoUrl: nullable, tokenAddress: z.string(), uid: nullable, researchSecurityId: nullable,
  reference: z.object({ source: z.literal("robinhood_rhj_rest"), semantics: z.literal("derived_rhj_underlying_x_current_multiplier"),
    priceUsd: nullable, bidUsd: nullable, askUsd: nullable, underlyingBidUsd: nullable, underlyingAskUsd: nullable, underlyingMidUsd: nullable, currentMultiplier: nullable,
    health: z.enum(["initializing", "healthy", "stale", "halted", "unavailable"]), sourceGeneratedAt: timestamp, observedAt: timestamp,
  }).strict(),
  dex: z.object({ source: z.literal("dexscreener"), semantics: z.literal("dex_execution_market_price"), status: z.enum(["initializing", "active", "stale", "no_pair", "unavailable"]),
    pairId: nullable, dexId: nullable, pairUrl: nullable, priceUsd: nullable, liquidityUsd: nullable, volume24hUsd: nullable, change24hPct: nullable, change7dPct: nullable, observedAt: timestamp,
    sparkline: z.array(z.object({ time: z.number().int(), priceUsd: z.string() }).strict()).max(1000),
  }).strict(),
}).strict();
export const stocksOverviewResponseSchema = z.object({ generatedAt: z.iso.datetime(), chainId: z.number().int(), sources: z.object({ reference: z.literal("robinhood_rhj_rest"), dexMarket: z.literal("dexscreener") }).strict(), tokens: z.array(stockTokenOverviewRowSchema).max(2048) }).strict();
