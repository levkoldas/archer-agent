/**
 * Versioned Stock Token chart presentation artifact (§27-§30, §49-§50).
 *
 * This module is CLIENT-SAFE: it imports only Zod and must never import
 * database modules, queue/Valkey, server-only code, chain-service, or any
 * secrets/config that require Node-only execution. The artifact is durable
 * conversation data persisted with assistant messages; `kind` + `version` +
 * Zod `safeParse` form the explicit compatibility boundary. Unknown or
 * malformed historical tool results fail closed rather than crashing the
 * conversation renderer.
 *
 * The artifact preserves ONLY which canonical Stock Token chart the assistant
 * intended to display — never provider responses. No embedUrl, pairId,
 * pairAddress, tokenAddress, candles, price, liquidity, volume, RHJ values,
 * multiplier, or chart cache data is stored here (§29). The browser obtains
 * current chart state through the authenticated chart BFF (§9).
 */
import { z } from "zod";

const stockTokenChartCandidateSchema = z.object({
  symbol: z.string().trim().min(1).max(16),
  name: z.string().trim().min(1).max(200),
});

export const stockTokenChartArtifactSchema = z.discriminatedUnion("resolution", [
  z.object({
    kind: z.literal("stock_token_chart"),
    version: z.literal(1),
    resolution: z.literal("resolved"),

    symbol: z.string().trim().min(1).max(16),
    name: z.string().trim().min(1).max(200),

    source: z.literal("dexscreener"),
    semantics: z.literal("dex_execution_market_price"),
  }),

  z.object({
    kind: z.literal("stock_token_chart"),
    version: z.literal(1),
    resolution: z.literal("ambiguous"),

    query: z.string().trim().min(1).max(100),

    candidates: z.array(stockTokenChartCandidateSchema).min(2).max(5),
  }),

  z.object({
    kind: z.literal("stock_token_chart"),
    version: z.literal(1),
    resolution: z.literal("not_found"),

    query: z.string().trim().min(1).max(100),
  }),

  z.object({
    kind: z.literal("stock_token_chart"),
    version: z.literal(1),
    resolution: z.literal("unavailable"),
  }),
]);

export type StockTokenChartArtifact = z.infer<typeof stockTokenChartArtifactSchema>;
