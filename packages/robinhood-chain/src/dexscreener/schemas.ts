/**
 * DEX Screener public REST API schemas (§7.1). Zod-first: TypeScript types
 * derive through `z.infer`. The provider is treated as a forward-compatible
 * surface: every optional/map field is read defensively (`pair.priceChange?.
 * h24 ?? null`) and unknown fields pass through (`passthrough`).
 *
 * Important semantics:
 *  - `pairAddress` is an OPAQUE provider identifier. For Uniswap v4 pools it
 *    is a 32-byte pool id, not a 20-byte EVM address — it must never pass
 *    through `viem.getAddress()`.
 *  - `txns`, `volume` and `priceChange` are maps keyed by arbitrary timeframe
 *    strings ("m5", "h1", "h6", "h24"). Do not define `h24`/`h6`/`h1` as
 *    mandatory properties; absence of a timeframe key means `null`, never
 *    zero.
 */
import { z } from "zod";

export const dexScreenerTokenSchema = z.object({
  address: z.string().min(1),
  name: z.string().optional(),
  symbol: z.string().optional(),
});
export type DexScreenerToken = z.infer<typeof dexScreenerTokenSchema>;

export const dexScreenerTxnWindowSchema = z.object({
  buys: z.number().nonnegative().optional(),
  sells: z.number().nonnegative().optional(),
});
export type DexScreenerTxnWindow = z.infer<typeof dexScreenerTxnWindowSchema>;

export const dexScreenerPairSchema = z
  .object({
    chainId: z.string().min(1),
    dexId: z.string().optional(),
    url: z.string().url().optional(),
    pairAddress: z.string().min(1),

    labels: z.array(z.string()).nullable().optional(),

    baseToken: dexScreenerTokenSchema,
    quoteToken: dexScreenerTokenSchema,

    priceNative: z.string().optional(),
    priceUsd: z.string().nullable().optional(),

    txns: z.record(z.string(), dexScreenerTxnWindowSchema).optional(),
    volume: z.record(z.string(), z.number()).optional(),
    priceChange: z.record(z.string(), z.number()).nullable().optional(),

    liquidity: z
      .object({
        usd: z.number().nullable().optional(),
        base: z.number().nullable().optional(),
        quote: z.number().nullable().optional(),
      })
      .nullable()
      .optional(),

    fdv: z.number().nullable().optional(),
    marketCap: z.number().nullable().optional(),
    pairCreatedAt: z.number().int().nullable().optional(),
  })
  .passthrough();
export type DexScreenerPair = z.infer<typeof dexScreenerPairSchema>;

/** `/token-pairs/v1/{chainId}/{tokenAddress}` response. */
export const dexScreenerTokenPairsResponseSchema = z.array(dexScreenerPairSchema);

/** `/tokens/v1/{chainId}/{tokenAddresses}` response. */
export const dexScreenerTokensResponseSchema = z.array(dexScreenerPairSchema);

/** `/latest/dex/pairs/{chainId}/{pairId}` response. */
export const dexScreenerPairResponseSchema = z
  .object({
    schemaVersion: z.string().optional(),
    pairs: z.array(dexScreenerPairSchema).nullable().optional(),
  })
  .passthrough();
export type DexScreenerPairResponse = z.infer<typeof dexScreenerPairResponseSchema>;
