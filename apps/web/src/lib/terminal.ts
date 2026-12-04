/**
 * Client-side Terminal contracts and helpers (§22-§33, §55-§56 of the
 * Terminal spec). This module is deliberately free of server-only imports so
 * it can be used from client components. Executable quote material never
 * crosses the browser boundary — the firm-quote response only carries display
 * fields plus the opaque quote handle.
 */
import type { StockTokenTradeBalances } from "@robinhood-agent/chain-service";
import type {
  StockTokenTerminalCapability,
  TerminalActivityItem,
  TerminalFirmQuoteResponse,
  TerminalMarketHealth,
  TerminalSide,
} from "@robinhood-agent/shared";

export type { TerminalSide };

export interface TerminalUniverseToken {
  uid: string | null;
  symbol: string;
  name: string;
  logoUrl: string | null;
  tokenAddress: string;
  status: "active" | "halted" | "inactive";
  reference: {
    priceUsd: string | null;
    health: string;
    observedAt: string | null;
  };
  dex: {
    status: string;
    priceUsd: string | null;
    liquidityUsd: string | null;
    volume24hUsd: string | null;
    change24hPct: string | null;
    observedAt: string | null;
  };
}

export interface TerminalUniverseResponse {
  generatedAt: string;
  chainId: number;
  tokens: TerminalUniverseToken[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface TerminalMarketResponse {
  asset: {
    uid: string;
    symbol: string;
    name: string;
    tokenAddress: string;
    status: string;
    logoUrl: string | null;
    currentMultiplier: string | null;
    pendingMultiplier: string | null;
    tradingCapabilities: Array<{ capability: string; value?: string | boolean }>;
  };
  wallet: {
    boundAddress: string | null;
  };
  reference: {
    source: "robinhood_rhj_rest";
    semantics: "derived_rhj_underlying_x_current_multiplier";
    rhjUnderlying: { bidUsd: string | null; askUsd: string | null; generatedAt: string | null };
    rhjTokenReference: {
      buyReferenceUsd: string | null;
      sellReferenceUsd: string | null;
      multiplier: string;
      generatedAt: string | null;
    };
    health: string;
    observedAt: string | null;
  } | null;
  dex: {
    source: "dexscreener";
    semantics: "dex_execution_market_price";
    priceUsdG: string | null;
    pairId: string | null;
    dexId: string | null;
    pairUrl: string | null;
    embedUrl: string | null;
    liquidityUsd: string | null;
    volume24hUsd: string | null;
    change24hPct: string | null;
    status: "initializing" | "active" | "stale" | "no_pair" | "unavailable";
    observedAt: string | null;
    chart: {
      pairId: string;
      dexId: string | null;
      pairUrl: string | null;
      embedUrl: string;
      quoteTokenAddress: string;
      quoteSymbol: "USDG" | "WETH";
      priceUsd: string | null;
      liquidityUsd: string | null;
      volume24hUsd: string | null;
      change24hPct: string | null;
      txns24h: number | null;
      observedAt: string;
      quality: "good" | "limited" | "thin";
      isExecutionPair: boolean;
    } | null;
  } | null;
  health: TerminalMarketHealth;
  capability: StockTokenTerminalCapability;
}

export interface TerminalBalancesResponse {
  chainId: number;
  walletAddress: string;
  asset: { uid: string; symbol: string; tokenAddress: string };
  observedAt: string | null;
  freshUntil: string;
  partial: boolean;
  balances: StockTokenTradeBalances;
  max: { buy: string | null; sell: string | null };
}

export interface TerminalQuoteRequest {
  assetUid: string;
  side: TerminalSide;
  inputAmount: string;
  slippageBps?: number;
}

export interface TerminalPrepareResponse {
  intentId: string;
  status: string;
  kind: string;
  actionClass: string;
  digest: string | null;
  denial: Record<string, unknown> | null;
  expiresAt: string | null;
  flowId: string;
  message: string;
}

export interface TerminalActivityResponse {
  items: TerminalActivityItem[];
}

// ---------------------------------------------------------------------------
// Display formatting (§52). Executable arithmetic stays in BigInt/decimal
// strings server-side; these helpers only shape display strings.
// ---------------------------------------------------------------------------

export function formatTokenAmount(value: string, decimals: number, maxFractionDigits = 8): string {
  try {
    const raw = BigInt(value);
    const divisor = 10n ** BigInt(decimals);
    const whole = raw / divisor;
    const fraction = raw % divisor;
    if (fraction === 0n) return whole.toString();
    const padded = fraction.toString().padStart(decimals, "0");
    const trimmed = padded.replace(/0+$/, "").slice(0, maxFractionDigits);
    return trimmed.length > 0 ? `${whole}.${trimmed}` : whole.toString();
  } catch {
    return value;
  }
}

export function formatUsdG(value: string | null | undefined, fractionDigits = 4): string {
  if (value === null || value === undefined) return "—";
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return "—";
  return parsed.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: fractionDigits });
}

export function formatUsdCompact(value: string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return "—";
  if (parsed >= 1_000_000_000) return `$${(parsed / 1_000_000_000).toFixed(2)}B`;
  if (parsed >= 1_000_000) return `$${(parsed / 1_000_000).toFixed(2)}M`;
  if (parsed >= 1_000) return `$${(parsed / 1_000).toFixed(1)}K`;
  return `$${parsed.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function formatChangePct(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return null;
  return `${parsed >= 0 ? "+" : ""}${parsed.toFixed(2)}%`;
}

export function formatEthBalance(wei: string): string {
  try {
    const raw = BigInt(wei);
    const divisor = 10n ** 18n;
    const whole = raw / divisor;
    const fraction = raw % divisor;
    if (fraction === 0n) return whole.toString();
    const trimmed = fraction.toString().padStart(18, "0").replace(/0+$/, "").slice(0, 6);
    return `${whole}.${trimmed}`;
  } catch {
    return wei;
  }
}

export function shortAddress(address: string): string {
  if (address.length < 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function terminalErrorCopy(code: string | undefined, status: number, fallback: string): string {
  if (!code) return fallback;
  const map: Record<string, string> = {
    asset_not_found: "This Stock Token could not be resolved from Robinhood's canonical registry.",
    asset_inactive: "This Stock Token is inactive and cannot be traded.",
    asset_halted: "Robinhood currently reports a trading halt for this Stock Token.",
    asset_not_canonical: "This Stock Token deployment is not the canonical Robinhood Chain contract.",
    eligibility_unverified: "Your eligibility for Stock Token trading is not verified yet.",
    eligibility_denied: "Stock Token trading is not available for your account.",
    terms_required: "Accept the Stock Token terms before trading.",
    sell_only: "Only selling is available for this account.",
    wallet_not_connected: "Connect the linked execution wallet before trading.",
    wallet_mismatch: "The connected wallet does not match the wallet bound to this account.",
    wrong_chain: "Robinhood Chain is required for Stock Token trading.",
    invalid_amount: "Enter a valid amount greater than zero.",
    insufficient_balance: "Your wallet balance is not enough for this amount.",
    insufficient_gas: "Your ETH balance is too low to pay network fees on Robinhood Chain.",
    quote_expired: "This quote expired. Request a fresh quote.",
    provider_rate_limited: "This execution provider is temporarily busy. Try refreshing the quote.",
    provider_authentication_failed: "An execution provider could not be authenticated.",
    provider_unavailable: "An execution provider is temporarily unavailable.",
    provider_invalid_response: "An execution provider returned an invalid response.",
    provider_unsupported_flow: "This execution provider flow is not supported.",
    no_liquidity: "No executable liquidity found.",
    no_executable_route: "No executable route is available for this amount right now.",
    approval_required: "An allowance approval is required before this trade can execute.",
    allowance_reset_required: "An allowance reset is required before this trade can execute.",
    simulation_failed: "The trade could not be simulated successfully.",
    user_rejected: "The wallet request was rejected.",
    transaction_reverted: "The transaction reverted on Robinhood Chain.",
    reconciliation_unknown: "The trade result is still being reconciled.",
    terminal_disabled: "Trading is not enabled for this account.",
    quote_requires_approval: "Complete the approval and request a fresh quote.",
  };
  const mapped = map[code];
  if (mapped) return mapped;
  if (status === 401) return "Sign in to continue.";
  if (status === 403) return "You do not have permission to do that.";
  if (status === 404) return "The requested item could not be found.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status >= 500) return "A service is temporarily unavailable. Try again shortly.";
  return fallback;
}

export type {
  TerminalFirmQuoteResponse,
  TerminalMarketHealth,
  StockTokenTerminalCapability,
  TerminalActivityItem,
};
