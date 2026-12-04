/**
 * Server-backed Stock Token market-data agent tools (§13, §36-§37).
 *
 * This builder owns the worker-backed / PostgreSQL / Valkey Stock Token
 * market plane: `getStockTokenPrice` (RHJ reference value + selected DEX
 * execution-market observation), `getMarketPrice` and the presentation tool
 * `showStockTokenChart`. These capabilities are independent of managed RPC
 * and of the brokerage connection — they read worker-maintained market state
 * and must remain available even when `hasManagedRpc()` is false.
 *
 * `showStockTokenChart` is a dedicated presentation/read capability (§11).
 * It resolves a canonical active Robinhood Stock Token from user-facing text
 * and returns a small, versioned presentation artifact; it never fetches the
 * chart (the browser chart card calls the authenticated chart BFF) and never
 * calls Dexscreener (§33-§34).
 *
 * Infrastructure failures are logged server-side and mapped to stable safe
 * error payloads; raw internal errors are never model-visible (§37).
 */
import "server-only";

import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { resolveStockTokenQuery, type StockTokenLookupResult } from "@robinhood-agent/chain-service";
import { createLogger } from "@robinhood-agent/logging";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain/networks";
import {
  stockTokenChartArtifactSchema,
  type StockTokenChartArtifact,
} from "@/lib/stock-token-agent-artifacts";

const log = createLogger({ component: "stock-token-market-tools" });

const STOCK_TOKEN_REFERENCE_UNAVAILABLE = "Stock Token reference data is temporarily unavailable.";
const MARKET_PRICE_UNAVAILABLE = "Market price data is temporarily unavailable.";

function unavailableChartArtifact(): StockTokenChartArtifact {
  return { kind: "stock_token_chart", version: 1, resolution: "unavailable" };
}

/**
 * Map a deterministic lookup result to the versioned chat presentation
 * artifact (§31). Only canonical identity (symbol + display name) survives;
 * the artifact never stores pair/provider/chart market state (§29).
 */
function chartArtifactFromLookup(query: string, result: StockTokenLookupResult): StockTokenChartArtifact {
  switch (result.status) {
    case "resolved":
      return {
        kind: "stock_token_chart",
        version: 1,
        resolution: "resolved",
        symbol: result.token.symbol,
        name: result.token.name,
        source: "dexscreener",
        semantics: "dex_execution_market_price",
      };
    case "ambiguous":
      return {
        kind: "stock_token_chart",
        version: 1,
        resolution: "ambiguous",
        query,
        candidates: result.candidates.map((candidate) => ({
          symbol: candidate.symbol,
          name: candidate.name,
        })),
      };
    case "not_found":
      return {
        kind: "stock_token_chart",
        version: 1,
        resolution: "not_found",
        query,
      };
  }
}

export function buildStockTokenMarketTools(): ToolSet {
  return {
    getStockTokenPrice: tool({
      description:
        "Return the current Stock Token reference value (Robinhood RHJ: underlying midpoint × currentMultiplier) and the selected DEX Screener execution-market data for a Stock Token. RHJ supplies the current Stock Token reference value; DEX Screener supplies selected onchain DEX execution-market data. The two semantics are never mixed.",
      inputSchema: z.object({ symbol: z.string().min(1).max(16) }),
      execute: async (input) => {
        const { getStockTokenReferenceAndDexMarket } = await import("@robinhood-agent/chain-service");
        try {
          const payload = await getStockTokenReferenceAndDexMarket(
            robinhoodChainNetwork().id,
            input.symbol.toUpperCase(),
          );
          if (!payload) {
            return { error: "Stock Token not found in the canonical RHJ registry" };
          }
          return {
            symbol: payload.symbol,
            tokenAddress: payload.tokenAddress,
            reference: {
              source: "robinhood_rhj_rest",
              underlyingBidUsd: payload.reference.underlyingBidUsd,
              underlyingAskUsd: payload.reference.underlyingAskUsd,
              underlyingMidUsd: payload.reference.underlyingMidUsd,
              currentMultiplier: payload.reference.currentMultiplier,
              tokenBidUsd: payload.reference.bidUsd,
              tokenAskUsd: payload.reference.askUsd,
              tokenMidUsd: payload.reference.priceUsd,
              health: payload.reference.health,
              generatedAt: payload.reference.sourceGeneratedAt,
              observedAt: payload.reference.observedAt,
            },
            dexMarket: payload.dexMarket
              ? {
                  source: "dexscreener",
                  pairId: payload.dexMarket.pairId,
                  dexId: payload.dexMarket.dexId,
                  priceUsd: payload.dexMarket.priceUsd,
                  liquidityUsd: payload.dexMarket.liquidityUsd,
                  volume24hUsd: payload.dexMarket.volume24hUsd,
                  change24hPct: payload.dexMarket.change24hPct,
                  observedAt: payload.dexMarket.observedAt,
                }
              : null,
          };
        } catch (error) {
          log.error(
            { err: error, symbol: input.symbol },
            "getStockTokenPrice failed to read Stock Token reference market data",
          );
          return { error: STOCK_TOKEN_REFERENCE_UNAVAILABLE };
        }
      },
    }),
    getMarketPrice: tool({
      description:
        "Return a brokerless USD market price. For canonical Robinhood Stock Tokens this is the RHJ reference value (midpoint × currentMultiplier). Non-Stock-Token assets are explicitly unsupported on this surface in the zero-Chainlink deployment — use brokerage quote tools for other assets when the brokerage is connected.",
      inputSchema: z.object({ asset: z.string().min(1).max(64) }),
      execute: async (input) => {
        const { getStockTokenReferenceAndDexMarket } = await import("@robinhood-agent/chain-service");
        try {
          const payload = await getStockTokenReferenceAndDexMarket(
            robinhoodChainNetwork().id,
            input.asset.toUpperCase(),
          );
          if (!payload) {
            // Deliberate product-level classification, not an infrastructure exception (§37).
            return {
              error: `unsupported_price_source: "${input.asset}" is not a canonical Robinhood Stock Token. RHJ reference pricing covers canonical Stock Tokens only; no Chainlink fallback exists.`,
            };
          }
          return {
            asset: payload.symbol,
            priceUsd: payload.reference.priceUsd,
            referenceHealth: payload.reference.health,
            source: "robinhood_rhj_rest",
            semantics: "derived_rhj_underlying_x_current_multiplier",
            underlyingBidUsd: payload.reference.underlyingBidUsd,
            underlyingAskUsd: payload.reference.underlyingAskUsd,
            currentMultiplier: payload.reference.currentMultiplier,
            dexMarket: payload.dexMarket
              ? {
                  pairId: payload.dexMarket.pairId,
                  dexId: payload.dexMarket.dexId,
                  priceUsd: payload.dexMarket.priceUsd,
                  liquidityUsd: payload.dexMarket.liquidityUsd,
                  volume24hUsd: payload.dexMarket.volume24hUsd,
                  change24hPct: payload.dexMarket.change24hPct,
                }
              : null,
            observedAt: payload.reference.observedAt,
            note: "Robinhood RHJ reference value for a canonical Stock Token; DEX Screener supplies the selected onchain DEX execution market.",
          };
        } catch (error) {
          log.error(
            { err: error, asset: input.asset },
            "getMarketPrice failed to read Stock Token reference market data",
          );
          return { error: MARKET_PRICE_UNAVAILABLE };
        }
      },
    }),
    showStockTokenChart: tool({
      description:
        'Resolve and display the DEX execution-market chart for a canonical Robinhood Stock Token. Use this when the user asks to show, inspect, open, find, or chart a Stock Token, or sends a terse company/ticker request such as "apple stock", "Apple", "AAPL", or "$AAPL" with no more specific action intent. The input may be a company name or ticker and is resolved deterministically against Archer\'s active Stock Token registry. This is a read/presentation capability and never creates a trade. The UI chart represents the selected Stock Token/USDG Dexscreener execution market, not Robinhood RHJ historical reference pricing. The UI determines current pair/chart availability; do not invent pair IDs, provider URLs, or historical values from this tool result.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(100),
      }),
      execute: async (input) => {
        try {
          const lookup = await resolveStockTokenQuery(input.query);
          const artifact = chartArtifactFromLookup(input.query, lookup);
          const parsed = stockTokenChartArtifactSchema.safeParse(artifact);
          if (!parsed.success) {
            log.error(
              { err: parsed.error, query: input.query, lookupStatus: lookup.status },
              "showStockTokenChart produced an artifact that failed schema validation",
            );
            return unavailableChartArtifact();
          }
          return parsed.data;
        } catch (error) {
          log.error({ err: error, query: input.query }, "showStockTokenChart lookup failed");
          return unavailableChartArtifact();
        }
      },
    }),
  };
}
