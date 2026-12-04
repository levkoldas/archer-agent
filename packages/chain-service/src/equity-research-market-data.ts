import type { EquityMarketDataReader } from "@robinhood-agent/equity-research";
import type {
  EquityPriceBundle,
  EquitySecuritySummary,
  ResearchSourceRef,
  ResearchWarning,
} from "@robinhood-agent/shared";
import { Decimal } from "decimal.js";
import { getStockTokenReferenceAndDexMarketByAddress } from "./stock-token-overview.js";

function spreadToReferencePct(tokenMarket: string | null, tokenReference: string | null): string | null {
  if (!tokenMarket || !tokenReference) return null;
  try {
    const reference = new Decimal(tokenReference);
    if (!reference.isPositive()) return null;
    return new Decimal(tokenMarket).div(reference).minus(1).mul(100).toDecimalPlaces(2).toFixed(2);
  } catch {
    return null;
  }
}

/**
 * Equity Research market adapter. This deliberately calls the existing
 * local-only overview reader (Valkey + PostgreSQL); it never instantiates an
 * RHJ or DEX Screener client and is therefore safe in both the worker metric
 * calculator and the Next.js BFF.
 */
export class CachedEquityMarketDataReader implements EquityMarketDataReader {
  async getPriceBundle(security: EquitySecuritySummary): Promise<{
    prices: EquityPriceBundle;
    sources: ResearchSourceRef[];
    warnings: ResearchWarning[];
  }> {
    const market = await getStockTokenReferenceAndDexMarketByAddress(security.token.chainId, security.token.address);
    const now = new Date().toISOString();
    // The existing cache contract names these values `underlying*Usd`; do not
    // relabel them as the security's local trading currency.
    const currency = "USD";
    if (!market) {
      return {
        prices: emptyPriceBundle(currency, "stock_token_market_cache_miss"),
        sources: [],
        warnings: [{ code: "market_data_unavailable", message: "No local Stock Token market record is available." }],
      };
    }

    // `underlyingMidUsd` is the raw RHJ underlier midpoint. The separately
    // multiplier-adjusted Stock Token reference (`priceUsd`) is not used for
    // issuer market capitalization.
    const underlying = market.reference.underlyingMidUsd;
    const tokenReference = market.reference.priceUsd;
    const rhjAsOf = market.reference.sourceGeneratedAt ?? market.reference.observedAt;
    const dexAsOf = market.dexMarket?.observedAt ?? null;
    const sources: ResearchSourceRef[] = [];
    if (rhjAsOf || underlying) {
      sources.push({
        id: `rhj-quote:${security.token.rhjAssetId ?? security.token.symbol}:${rhjAsOf ?? "cached"}`,
        provider: "rhj",
        label: `Robinhood RHJ raw underlier and multiplier-adjusted token reference for ${security.token.symbol}`,
        url: `https://api.robinhood.com/rhj/prices/${encodeURIComponent(security.token.symbol)}`,
        retrievedAt: market.reference.observedAt ?? rhjAsOf ?? now,
        ...(rhjAsOf ? { asOf: rhjAsOf } : {}),
      });
    }
    if (market.dexMarket) {
      sources.push({
        id: `dexscreener-pair:${market.dexMarket.pairId ?? security.token.address}:${dexAsOf ?? "cached"}`,
        provider: "dexscreener",
        label: `DEX Screener token execution market for ${security.token.symbol}`,
        ...(market.dexMarket.pairUrl ? { url: market.dexMarket.pairUrl } : {}),
        retrievedAt: dexAsOf ?? now,
        ...(dexAsOf ? { asOf: dexAsOf } : {}),
      });
    }
    const rhjSource = sources.find((source) => source.provider === "rhj");
    const prices: EquityPriceBundle = {
      underlyingReference: {
        value: underlying,
        currency,
        asOf: rhjAsOf,
        source: "rhj",
      },
      tokenReference: {
        value: tokenReference,
        currency,
        asOf: rhjAsOf,
        source: "rhj",
      },
      tokenMarket: {
        value: market.dexMarket?.priceUsd ?? null,
        quoteCurrency: market.dexMarket?.priceUsd ? "USD" : null,
        asOf: dexAsOf,
        source: "dexscreener",
        status: market.dexMarket?.status ?? "unavailable",
        pairId: market.dexMarket?.pairId ?? null,
        liquidityUsd: market.dexMarket?.liquidityUsd ?? null,
        volume24hUsd: market.dexMarket?.volume24hUsd ?? null,
        spreadToReferencePct: spreadToReferencePct(market.dexMarket?.priceUsd ?? null, tokenReference),
      },
      valuationInput: {
        value: underlying,
        currency: underlying ? currency : null,
        asOf: rhjAsOf,
        sourceRef: underlying ? rhjSource?.id ?? null : null,
        reasonUnavailable: underlying ? null : `rhj_reference_${market.reference.health}`,
      },
    };
    const warnings: ResearchWarning[] = [
      ...(["stale", "unavailable", "initializing"].includes(market.reference.health)
        ? [{ code: `rhj_reference_${market.reference.health}`, message: "The RHJ underlying/reference quote is stale or unavailable." }]
        : []),
      ...(market.dexMarket && ["stale", "unavailable", "no_pair", "initializing"].includes(market.dexMarket.status)
        ? [{ code: `dex_market_${market.dexMarket.status}`, message: "The separate Stock Token DEX market is stale or unavailable." }]
        : []),
    ];
    return { prices, sources, warnings };
  }
}

function emptyPriceBundle(currency: string, reason: string): EquityPriceBundle {
  return {
    underlyingReference: { value: null, currency, asOf: null, source: "rhj" },
    tokenReference: { value: null, currency, asOf: null, source: "rhj" },
    tokenMarket: {
      value: null,
      quoteCurrency: null,
      asOf: null,
      source: "dexscreener",
      status: "unavailable",
      pairId: null,
      liquidityUsd: null,
      volume24hUsd: null,
      spreadToReferencePct: null,
    },
    valuationInput: { value: null, currency: null, asOf: null, sourceRef: null, reasonUnavailable: reason },
  };
}
