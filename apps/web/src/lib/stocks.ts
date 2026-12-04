/**
 * Client-side Stock Tokens workspace constants and types.
 *
 * These mirror the server API contract (`/api/stocks`, `/api/stocks/:symbol/
 * chart`) and the shared service enums. This module is deliberately free of
 * server-only imports so it can be used from client components.
 *
 * The contract is source-explicit: `reference` is the Robinhood RHJ
 * reference value (RHJ midpoint × currentMultiplier) and `dex` is the
 * selected DEX Screener pair execution market. The two are distinct series
 * and are never silently merged.
 */
export type StockTokenReferenceHealth = "initializing" | "healthy" | "stale" | "halted" | "unavailable";

export type DexMarketStatus = "initializing" | "active" | "stale" | "no_pair" | "unavailable";

export interface StockTokenOverviewRow {
  symbol: string;
  name: string;
  logoUrl: string | null;
  tokenAddress: string;
  /** Canonical Robinhood RHJ asset UID (stable across chain deployments). */
  uid: string | null;
  researchSecurityId: string | null;

  reference: {
    source: "robinhood_rhj_rest";
    semantics: "derived_rhj_underlying_x_current_multiplier";

    priceUsd: string | null;
    bidUsd: string | null;
    askUsd: string | null;

    underlyingBidUsd: string | null;
    underlyingAskUsd: string | null;
    underlyingMidUsd: string | null;

    currentMultiplier: string | null;

    health: StockTokenReferenceHealth;

    sourceGeneratedAt: string | null;
    observedAt: string | null;
  };

  dex: {
    source: "dexscreener";
    semantics: "dex_execution_market_price";

    status: DexMarketStatus;

    pairId: string | null;
    dexId: string | null;
    pairUrl: string | null;

    priceUsd: string | null;
    liquidityUsd: string | null;
    volume24hUsd: string | null;

    change24hPct: string | null;
    change7dPct: string | null;

    observedAt: string | null;

    sparkline: Array<{
      time: number;
      priceUsd: string;
    }>;
  };
}

export interface StocksOverviewResponse {
  generatedAt: string;
  chainId: number;

  sources: {
    reference: "robinhood_rhj_rest";
    dexMarket: "dexscreener";
  };

  tokens: StockTokenOverviewRow[];
}

export interface StockTokenDexCandle {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
}

export interface StockTokenDexChartResponse {
  chainId: number;
  observedAt: string | null;
  symbol: string;
  tokenAddress: string;

  provider: "dexscreener";
  semantics: "dex_execution_market_price";

  status: "ready" | "no_pair" | "stale" | "unavailable";

  pair: {
    pairId: string;
    dexId: string | null;
    pairUrl: string | null;
    liquidityUsd: string | null;
    volume24hUsd: string | null;
  } | null;

  embedUrl: string | null;

  localFallback: {
    semantics: "sampled_dexscreener_execution_price";
    interval: "1m" | "5m" | "1h" | "1d";
    observedAt: string | null;
    candles: StockTokenDexCandle[];
  };
}

// ---------------------------------------------------------------------------
// Robinhood RHJ underlying quote (§27). Mirror of the server contract for
// `GET /api/stocks/:symbol/prices`. The raw underlying-equity bid/ask plus
// the derived Stock Token-equivalent values.
// ---------------------------------------------------------------------------

export type RhjQuoteFreshness = "fresh" | "stale";

export interface StockTokenRhjPriceResponse {
  symbol: string;
  name: string;
  tokenAddress: string;

  source: "robinhood_rhj_rest";
  semantics: "raw_underlying_equity_bid_ask";

  quote: {
    currency: string | null;
    bid: string | null;
    ask: string | null;
    dailyTradingVolume: string | null;
    isTradingHalt: boolean | null;
    generatedAt: string | null;
  };

  derived: {
    mid: string | null;
    spread: string | null;
    spreadBps: string | null;
  };

  stockTokenEquivalent: {
    currentMultiplier: string;
    bidUsd: string | null;
    askUsd: string | null;
    midUsd: string | null;
    semantics: "derived_rhj_underlying_x_current_multiplier";
  } | null;

  observedAt: string;

  freshness: {
    status: RhjQuoteFreshness;
    observedAgeSeconds: number;
  };
}

/**
 * Whole-universe contract for `GET /api/stocks/prices` (§42). The worker
 * maintains an aggregate Valkey snapshot so a table can be populated from one
 * request instead of N per-symbol calls.
 */
export interface StockTokenRhjPriceUniverseResponse {
  generatedAt: string;
  chainId: number;
  source: "robinhood_rhj_rest";
  semantics: "raw_underlying_equity_bid_ask";
  tokens: StockTokenRhjPriceResponse[];
}

/**
 * §32: RHJ reports "0" for dailyTradingVolume when the value is unavailable.
 * Render "—" (never "0 shares") for zero/missing; non-zero values are
 * formatted for display while the API retains the exact decimal string.
 */
export function formatRhjVolume(volume: string | null | undefined): string {
  if (volume === null || volume === undefined) return "—";
  const value = Number.parseFloat(volume);
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 2 })}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

// ---------------------------------------------------------------------------
// Reference-health presentation (§25). The retired oracle concepts ("No
// feed", "Paused oracle", "Sequencer down", "Sequencer grace", "Off hours")
// do not exist in the RHJ reference model — freshness is freshness and halt
// state comes from RHJ itself.
// ---------------------------------------------------------------------------

interface HealthPresentation {
  label: string;
  /** Badge variant: default | secondary | outline | destructive */
  variant: "default" | "secondary" | "outline" | "destructive";
  detail: string;
}

export function healthPresentation(health: StockTokenReferenceHealth | null | undefined): HealthPresentation {
  switch (health) {
    case "initializing":
      return {
        label: "Initializing",
        variant: "secondary",
        detail: "Robinhood RHJ reference quotes are still being collected for the first sweep.",
      };
    case "healthy":
      return {
        label: "Healthy",
        variant: "default",
        detail: "Robinhood RHJ reference price (midpoint × current multiplier) is current.",
      };
    case "stale":
      return {
        label: "Delayed",
        variant: "destructive",
        detail: "The last Robinhood RHJ quote is older than 45 seconds; the reference value may be outdated.",
      };
    case "halted":
      return {
        label: "Halted",
        variant: "secondary",
        detail: "Robinhood reports an active trading halt for the underlying equity.",
      };
    case "unavailable":
    default:
      return {
        label: "Unavailable",
        variant: "destructive",
        detail: "No usable Robinhood RHJ reference quote is currently available for this Stock Token.",
      };
  }
}

/** User-facing filter groups for the workspace filter control. */
export const STOCK_HEALTH_FILTERS = [
  { value: "all", label: "All tokens", health: null },
  { value: "initializing", label: "Initializing", health: ["initializing"] },
  { value: "healthy", label: "Healthy", health: ["healthy"] },
  { value: "delayed", label: "Delayed", health: ["stale"] },
  { value: "halted", label: "Halted", health: ["halted"] },
  { value: "unavailable", label: "Unavailable", health: ["unavailable"] },
] as const;

export type StockHealthFilterValue = (typeof STOCK_HEALTH_FILTERS)[number]["value"];

export function matchesHealthFilter(
  health: StockTokenReferenceHealth | null | undefined,
  filter: StockHealthFilterValue,
): boolean {
  if (filter === "all") return true;
  const entry = STOCK_HEALTH_FILTERS.find((candidate) => candidate.value === filter);
  if (!entry?.health) return true;
  return (entry.health as readonly string[]).includes(health ?? "unavailable");
}

export function formatUsdPrice(priceUsd: string | null | undefined): string {
  if (!priceUsd) return "—";
  const value = Number.parseFloat(priceUsd);
  if (!Number.isFinite(value)) return "—";
  if (value >= 1) return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

export function formatChangePct(changePct: string | null | undefined): string | null {
  if (changePct === null || changePct === undefined) return null;
  const value = Number.parseFloat(changePct);
  if (!Number.isFinite(value)) return null;
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

/** Compact USD display for liquidity/volume figures. */
export function formatUsdCompact(valueUsd: string | null | undefined): string {
  if (valueUsd === null || valueUsd === undefined) return "—";
  const value = Number.parseFloat(valueUsd);
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}
