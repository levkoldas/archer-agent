import { z } from "zod";
export const cachePolicySchema = z.object({
  id: z.string().min(1), version: z.number().int().positive(), freshForMs: z.number().int().nonnegative(),
  maxBytes: z.number().int().positive().max(1_048_576).default(262_144),
  originTimeoutMs: z.number().int().positive().max(120_000).default(30_000), scope: z.enum(["public", "connection", "private"]),
}).strict();
export type CachePolicy = z.infer<typeof cachePolicySchema>;
export type ReadMode = "normal" | "strict" | "sample";
export function policy(id: string, freshForMs: number, scope: CachePolicy["scope"] = "public", maxBytes = 262_144): CachePolicy {
  return cachePolicySchema.parse({ id, version: 1, freshForMs, scope, maxBytes });
}
export const policies = {
  brokerAccounts: policy("broker.accounts", 30_000, "connection"), brokerPortfolio: policy("broker.portfolio", 30_000, "connection"),
  brokerPositions: policy("broker.positions", 30_000, "connection"), brokerQuote: policy("broker.quote", 10_000, "connection"),
  brokerHistory: policy("broker.history", 60_000, "connection"), brokerTaxLots: policy("broker.tax-lots", 30_000, "connection"),
  watchlists: policy("broker.watchlists", 10_000, "connection"), watchlistItems: policy("broker.watchlist-items", 30_000, "connection"),
  scans: policy("broker.scans", 60_000, "connection"), scannerFilters: policy("broker.scanner-filters", 300_000, "connection"),
  rhjAssets: policy("rhj.assets", 15_000, "public", 1_048_576), rhjPrices: policy("rhj.prices", 15_000), rhjActions: policy("rhj.actions", 3_600_000),
  dexPairs: policy("dex.pairs", 15_000), dexPromotions: policy("dex.promotions", 300_000), projection: policy("dex.projection", 60_000),
  openfigi: policy("openfigi.mapping", 86_400_000),
} as const;
