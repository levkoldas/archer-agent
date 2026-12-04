/**
 * Shared In-App Stock Token Trading Terminal contracts (§7-§9, §24-§25,
 * §29, §33, §55 of the Terminal spec). Types that cross the web/chain-service
 * boundary. Deliberately free of server-only imports so client components can
 * use the display types; executable quote material never crosses the browser
 * boundary.
 *
 * Terminology is fixed by Robinhood's brand guidance: "Stock Tokens" and
 * "Robinhood Chain" in full. RHJ USD reference values and DEX USDG execution
 * prices are distinct series and are never conflated.
 */
import { z } from "zod";

export const terminalSideSchema = z.enum(["buy", "sell"]);
export type TerminalSide = z.infer<typeof terminalSideSchema>;

/**
 * Side-specific Terminal capability (§8). Acquisition (BUY) and disposal
 * (SELL) are independent policy decisions; wallet connectivity, balances,
 * RHJ `tradingCapabilities`, brokerage connectivity and provider availability
 * never establish eligibility.
 */
export const stockTokenTerminalCapabilitySchema = z.object({
  view: z.boolean(),
  quoteBuy: z.boolean(),
  executeBuy: z.boolean(),
  quoteSell: z.boolean(),
  executeSell: z.boolean(),
  status: z.enum(["enabled", "read_only", "sell_only", "unverified", "restricted", "terms_required"]),
  reasonCode: z.string().optional(),
});
export type StockTokenTerminalCapability = z.infer<typeof stockTokenTerminalCapabilitySchema>;

/** The four price concepts the Terminal must keep distinct (§24). */
export const stockTokenTerminalPriceBundleSchema = z.object({
  rhjUnderlying: z.object({
    bidUsd: z.string().nullable(),
    askUsd: z.string().nullable(),
    generatedAt: z.string().nullable(),
  }),
  rhjTokenReference: z.object({
    buyReferenceUsd: z.string().nullable(),
    sellReferenceUsd: z.string().nullable(),
    multiplier: z.string(),
    generatedAt: z.string().nullable(),
  }),
  dexMarket: z.object({
    priceUsdG: z.string().nullable(),
    pairAddress: z.string().nullable(),
    sampledAt: z.string().nullable(),
  }),
  execution: z
    .object({
      provider: z.string(),
      expectedAveragePriceUsdG: z.string().nullable(),
      minimumOutput: z.string().nullable(),
      quotedAt: z.string(),
      expiresAt: z.string(),
    })
    .optional(),
});
export type StockTokenTerminalPriceBundle = z.infer<typeof stockTokenTerminalPriceBundleSchema>;

/** USDG/USD parity is always explicit when a reference deviation is computed (§25). */
export const referenceDeviationSchema = z.object({
  approximateReferenceDeviationBps: z.string(),
  usdGParityAssumed: z.literal(true),
});
export type ReferenceDeviation = z.infer<typeof referenceDeviationSchema>;

/** Independent market-health model (§55). */
export const terminalMarketHealthSchema = z.object({
  asset: z.enum(["active", "inactive"]),
  rhj: z.enum(["healthy", "stale", "halted", "unavailable"]),
  dex: z.enum(["healthy", "stale", "low_liquidity", "direct_pair_unavailable", "unavailable"]),
  execution: z.enum(["unknown", "available", "provider_degraded", "no_route"]),
});
export type TerminalMarketHealth = z.infer<typeof terminalMarketHealthSchema>;

/** Firm quote request — the browser may only submit identity/amount/side (§29). */
export const terminalQuoteRequestSchema = z.object({
  assetUid: z.string().min(1).max(128),
  side: terminalSideSchema,
  inputAmount: z.string().regex(/^\d+(?:\.\d+)?$/, "human decimal source amount"),
  slippageBps: z.number().int().min(0).max(10_000).optional(),
});
export type TerminalQuoteRequest = z.infer<typeof terminalQuoteRequestSchema>;

/** Display-safe firm quote response — never executable calldata (§33). */
export const terminalFirmQuoteResponseSchema = z.object({
  quoteHandle: z.string(),
  flowId: z.string(),
  asset: z.object({
    uid: z.string(),
    symbol: z.string(),
    name: z.string(),
    tokenAddress: z.string(),
    currentMultiplier: z.string(),
  }),
  side: terminalSideSchema,
  input: z.object({
    symbol: z.string(),
    amount: z.string(),
    amountBaseUnits: z.string(),
    decimals: z.number().int(),
  }),
  output: z.object({
    symbol: z.string(),
    expectedAmount: z.string(),
    minimumAmount: z.string().nullable(),
    decimals: z.number().int(),
  }),
  execution: z.object({
    provider: z.string(),
    routeKind: z.string().nullable(),
    protocolPath: z.array(z.string()),
    expectedAveragePriceUsdG: z.string().nullable(),
    gasEstimate: z.string().nullable(),
    estimatedGasCostEth: z.string().nullable(),
    approvalRequired: z.boolean(),
    approvalKind: z.enum(["none", "approval", "allowance_reset"]),
    quotedAt: z.string(),
    expiresAt: z.string(),
  }),
  reference: z.object({
    rhjBuyReferenceUsd: z.string().nullable(),
    rhjSellReferenceUsd: z.string().nullable(),
    generatedAt: z.string().nullable(),
  }),
  alternatives: z.array(
    z.object({
      provider: z.string(),
      routeKind: z.string().nullable(),
      expectedOutput: z.string(),
      minimumOutput: z.string().nullable(),
    }),
  ),
  providerFailures: z.array(
    z.object({
      provider: z.string(),
      code: z.string(),
      customerMessage: z.string(),
    }),
  ),
  warnings: z.array(
    z.object({
      code: z.string(),
      message: z.string(),
    }),
  ),
});
export type TerminalFirmQuoteResponse = z.infer<typeof terminalFirmQuoteResponseSchema>;

/**
 * Locally sampled DEX-history response contract (§66). This remains available
 * for diagnostics/analytics and fallback consumers; the primary Terminal chart
 * is the canonical DEX Screener embed and does not manufacture candles from
 * these periodic samples.
 */
export const terminalCandleResponseSchema = z.object({
  assetUid: z.string(),
  tokenAddress: z.string(),
  pairAddress: z.string().nullable(),
  selectedAt: z.string().nullable(),
  source: z.literal("sampled_dexscreener_execution_price"),
  quoteToken: z.literal("USDG"),
  interval: z.enum(["1m", "5m", "1h", "1d"]),
  nextCursor: z.object({
    before: z.number().int().positive(),
    beforePair: z.string().min(1),
    from: z.number().int().positive(),
    to: z.number().int().positive(),
    interval: z.enum(["1m", "5m", "1h", "1d"]),
    limit: z.number().int().min(1).max(5_000),
  }).nullable(),
  candles: z.array(
    z.object({
      time: z.number(),
      pairAddress: z.string(),
      currentSelection: z.boolean(),
      open: z.string(),
      high: z.string(),
      low: z.string(),
      close: z.string(),
      sampleCount: z.number().int().positive(),
      firstObservedAt: z.string(),
      lastObservedAt: z.string(),
      volume: z.string().optional(),
    }),
  ),
  generatedAt: z.string(),
  stale: z.boolean(),
});
export type TerminalCandleResponse = z.infer<typeof terminalCandleResponseSchema>;

/** Terminal activity row grouped by flowId (§71). */
export const terminalActivityItemSchema = z.object({
  flowId: z.string(),
  side: terminalSideSchema,
  symbol: z.string(),
  assetUid: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  actions: z.array(
    z.object({
      intentId: z.string(),
      kind: z.string(),
      actionClass: z.string(),
      status: z.string(),
      txHash: z.string().nullable(),
      quoteProvider: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
  finalStatus: z.string(),
});
export type TerminalActivityItem = z.infer<typeof terminalActivityItemSchema>;
