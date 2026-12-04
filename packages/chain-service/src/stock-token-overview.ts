import type { z } from "zod";
import { stockTokenDexChartResponseSchema, type stockTokenDexCandleSchema, stocksOverviewResponseSchema, type stockTokenOverviewRowSchema } from "./market-projection-schemas.js";
import { marketProjection, withMarketRevisions } from "./market-projection-cache.js";
/**
 * Unified Stocks overview service (§21-§23, §29). Builds the source-explicit
 * overview contract from PostgreSQL + Valkey only — never from upstream
 * providers. RHJ reference values and DEX execution prices are distinct
 * nested namespaces and can never be silently merged.
 *
 *   reference.*  = RHJ midpoint × currentMultiplier (robinhood_rhj_rest)
 *   dex.*        = selected DEX Screener pair execution market (dexscreener)
 */
import { Decimal } from "decimal.js";
import { STOCK_TOKEN_RHJ_PRICE_CACHE_TTL_SECONDS, STOCK_TOKEN_RHJ_PRICE_FRESH_THRESHOLD_SECONDS } from "@robinhood-agent/config";
import {
  getDexChange7dForPairs,
  getDexChartFallback,
  getDexPairCandidates,
  getDexPairCandidatesByTokens,
  getDexSparklinesForPairs,
  getSelectedDexPair,
  listActiveRhjStockTokens,
  listDexMarketStates,
  resolveRhjStockTokenByAddress,
  resolveRhjStockTokenBySymbol,
  equitySecurityIdsForTokenAddresses,
  STOCK_TOKEN_CHAIN_ID,
  type DexChange7dResult,
  type DexMarketStateRow,
  type DexPairCandidateRow,
} from "@robinhood-agent/db";
import {
  ROBINHOOD_CHAIN_USDG,
  ROBINHOOD_CHAIN_WETH,
  buildDexScreenerEmbedUrl,
  buildDexScreenerPairUrl,
} from "@robinhood-agent/robinhood-chain";
import {
  buildStockTokenReferencePrice,
  getCachedStockTokenRhjPrice,
  getCachedStockTokenRhjPriceUniverse,
  isRhjQuoteFresh,
  type CachedRhjPriceSnapshot,
} from "./stock-token-rhj-prices.js";

// ---------------------------------------------------------------------------
// Public contract (§21)
// ---------------------------------------------------------------------------

export type DexMarketStatus = "initializing" | "active" | "stale" | "no_pair" | "unavailable";

export type StockTokenOverviewRow = z.infer<typeof stockTokenOverviewRowSchema>;
export type StocksOverviewResponse = z.infer<typeof stocksOverviewResponseSchema>;
export type StockTokenDexChartResponse = z.infer<typeof stockTokenDexChartResponseSchema>;
export type StockTokenDexCandle = z.infer<typeof stockTokenDexCandleSchema>;

export type DexChartQuality = "good" | "limited" | "thin";

/**
 * Best DEX Screener pair for visual market history. This is deliberately
 * independent from the canonical Stock Token/USDG execution pair: when that
 * direct pool is extremely thin, a materially more active Stock-Token-as-base
 * pool may provide the useful historical chart while execution semantics stay
 * anchored to USDG.
 */
export interface StockTokenDexChartMarket {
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
  quality: DexChartQuality;
  isExecutionPair: boolean;
}

// ---------------------------------------------------------------------------
// Row assembly helpers
// ---------------------------------------------------------------------------

function referenceForSnapshot(
  snapshot: CachedRhjPriceSnapshot | undefined,
  universeReady: boolean,
  now: Date,
): StockTokenOverviewRow["reference"] {
  const empty: StockTokenOverviewRow["reference"] = {
    source: "robinhood_rhj_rest",
    semantics: "derived_rhj_underlying_x_current_multiplier",
    priceUsd: null,
    bidUsd: null,
    askUsd: null,
    underlyingBidUsd: null,
    underlyingAskUsd: null,
    underlyingMidUsd: null,
    currentMultiplier: null,
    health: "initializing",
    sourceGeneratedAt: null,
    observedAt: null,
  };
  if (!universeReady) return empty;
  if (!snapshot) {
    return { ...empty, health: "unavailable" };
  }
  const reference = buildStockTokenReferencePrice(snapshot, now);
  return {
    source: "robinhood_rhj_rest",
    semantics: "derived_rhj_underlying_x_current_multiplier",
    priceUsd: reference.tokenEquivalent.midUsd,
    bidUsd: reference.tokenEquivalent.bidUsd,
    askUsd: reference.tokenEquivalent.askUsd,
    underlyingBidUsd: reference.underlying.bidUsd,
    underlyingAskUsd: reference.underlying.askUsd,
    underlyingMidUsd: reference.underlying.midUsd,
    currentMultiplier: reference.multiplier,
    health: reference.health,
    sourceGeneratedAt: reference.sourceGeneratedAt,
    observedAt: reference.observedAt,
  };
}

const DEX_MARKET_FRESH_MS = 180_000;
const RHJ_MARKET_FRESH_MS = STOCK_TOKEN_RHJ_PRICE_FRESH_THRESHOLD_SECONDS * 1000;
const OVERVIEW_FRESH_MS = 5000;

function isDexMarketFresh(observedAt: string | null, now: number): boolean {
  if (!observedAt) return false;
  const age = now - Date.parse(observedAt);
  return age >= 0 && age < DEX_MARKET_FRESH_MS;
}

function dexMarketProjection(
  state: DexMarketStateRow | null,
  candidate: DexPairCandidateRow | null,
  now: number,
): Omit<StockTokenOverviewRow["dex"], "sparkline" | "change7dPct"> {
  const observedAt = candidate?.lastSeenAt.toISOString() ?? null;
  let status = state?.status ?? "initializing";
  if (state?.selectedPairId && !candidate) status = "unavailable";
  else if (status === "active" && !isDexMarketFresh(observedAt, now)) status = "stale";
  return {
    source: "dexscreener",
    semantics: "dex_execution_market_price",
    status,
    pairId: state?.selectedPairId ?? null,
    dexId: candidate?.dexId ?? state?.selectedDexId ?? null,
    pairUrl: candidate ? buildDexScreenerPairUrl(candidate.pairId) : null,
    priceUsd: candidate?.lastPriceUsd ?? null,
    liquidityUsd: candidate?.lastLiquidityUsd ?? null,
    volume24hUsd: candidate?.lastVolume24hUsd ?? null,
    change24hPct: candidate?.lastPriceChange24hPct ?? null,
    observedAt,
  };
}

const DEX_CHART_CANDIDATE_MAX_AGE_MS = 3 * 60 * 60 * 1_000;
const DEX_CHART_GOOD_LIQUIDITY_USD = new Decimal(5_000);
const DEX_CHART_GOOD_VOLUME_24H_USD = new Decimal(1_000);
const DEX_CHART_GOOD_TXNS_24H = 10;
const DEX_CHART_LIMITED_LIQUIDITY_USD = new Decimal(1_000);
const DEX_CHART_LIMITED_VOLUME_24H_USD = new Decimal(100);
const DEX_CHART_LIMITED_TXNS_24H = 3;

function candidateDecimal(value: string | null): Decimal | null {
  if (value === null) return null;
  try {
    const parsed = new Decimal(value);
    return parsed.isFinite() && !parsed.isNegative() ? parsed : null;
  } catch {
    return null;
  }
}

function candidateTxns24h(candidate: DexPairCandidateRow): number | null {
  const txns = candidate.lastTxns24h;
  if (!txns) return null;
  if (txns.buys === null && txns.sells === null) return null;
  const buys = txns.buys ?? 0;
  const sells = txns.sells ?? 0;
  const total = buys + sells;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function candidateQuoteSymbol(candidate: DexPairCandidateRow): "USDG" | "WETH" | null {
  const quote = candidate.quoteTokenAddress.toLowerCase();
  if (quote === ROBINHOOD_CHAIN_USDG.toLowerCase()) return "USDG";
  if (quote === ROBINHOOD_CHAIN_WETH.toLowerCase()) return "WETH";
  return null;
}

function dexChartQuality(candidate: DexPairCandidateRow): DexChartQuality {
  const liquidity = candidateDecimal(candidate.lastLiquidityUsd);
  const volume = candidateDecimal(candidate.lastVolume24hUsd);
  const txns = candidateTxns24h(candidate);

  if (
    (liquidity !== null && liquidity.gte(DEX_CHART_GOOD_LIQUIDITY_USD)) ||
    (volume !== null && volume.gte(DEX_CHART_GOOD_VOLUME_24H_USD)) ||
    (txns !== null && txns >= DEX_CHART_GOOD_TXNS_24H)
  ) {
    return "good";
  }

  if (
    (liquidity !== null && liquidity.gte(DEX_CHART_LIMITED_LIQUIDITY_USD)) ||
    (volume !== null && volume.gte(DEX_CHART_LIMITED_VOLUME_24H_USD)) ||
    (txns !== null && txns >= DEX_CHART_LIMITED_TXNS_24H)
  ) {
    return "limited";
  }

  return "thin";
}

function chartQualityRank(quality: DexChartQuality): number {
  return quality === "good" ? 2 : quality === "limited" ? 1 : 0;
}

function compareCandidateMetric(a: Decimal | null, b: Decimal | null): number {
  if (a !== null && b === null) return -1;
  if (a === null && b !== null) return 1;
  if (a === null || b === null || a.eq(b)) return 0;
  return b.cmp(a);
}

/** Rank chart candidates by visible market activity rather than by execution
 * depth alone. A healthy execution pair is kept stable; once the direct USDG
 * market is limited/thin, the best trusted chart candidate may take over. */
function bestDexChartCandidate(candidates: DexPairCandidateRow[]): DexPairCandidateRow | null {
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    const quality = chartQualityRank(dexChartQuality(b)) - chartQualityRank(dexChartQuality(a));
    if (quality !== 0) return quality;

    const txnsA = candidateTxns24h(a);
    const txnsB = candidateTxns24h(b);
    if (txnsA !== null && txnsB === null) return -1;
    if (txnsA === null && txnsB !== null) return 1;
    if (txnsA !== null && txnsB !== null && txnsA !== txnsB) return txnsB - txnsA;

    const volume = compareCandidateMetric(candidateDecimal(a.lastVolume24hUsd), candidateDecimal(b.lastVolume24hUsd));
    if (volume !== 0) return volume;
    const liquidity = compareCandidateMetric(candidateDecimal(a.lastLiquidityUsd), candidateDecimal(b.lastLiquidityUsd));
    if (liquidity !== 0) return liquidity;
    return a.pairId.localeCompare(b.pairId);
  })[0]!;
}

/**
 * Resolve the provider pair that should back an interactive historical chart.
 * Reads PostgreSQL only. Fresh trusted WETH chart candidates are considered;
 * a healthy canonical USDG execution pair remains preferred, while a
 * limited/thin direct pair can yield to the more active trusted market.
 */
export async function getStockTokenDexChartMarketByAddress(
  chainId: number,
  tokenAddress: string,
  executionPairId: string | null,
): Promise<StockTokenDexChartMarket | null> {
  const candidates = await getDexPairCandidates(chainId, tokenAddress);
  return stockTokenDexChartMarketFromCandidates(candidates, executionPairId);
}

function stockTokenDexChartMarketFromCandidates(
  candidates: DexPairCandidateRow[],
  executionPairId: string | null,
): StockTokenDexChartMarket | null {
  if (candidates.length === 0) return null;

  const nowMs = Date.now();
  const recent = candidates.filter(candidate => {
    const age = nowMs - candidate.lastSeenAt.getTime();
    return candidateQuoteSymbol(candidate) !== null && age >= 0 && age <= DEX_CHART_CANDIDATE_MAX_AGE_MS;
  });
  const executionPair = executionPairId
    ? candidates.find(candidate => candidate.pairId === executionPairId &&
      candidateQuoteSymbol(candidate) === "USDG" && candidate.lastSeenAt.getTime() <= nowMs) ?? null
    : null;
  const executionPairFresh = executionPair !== null && nowMs - executionPair.lastSeenAt.getTime() <= DEX_CHART_CANDIDATE_MAX_AGE_MS;
  const best = bestDexChartCandidate(recent);

  let chosen = executionPair ?? best;
  if (best && (!executionPair || !executionPairFresh || dexChartQuality(executionPair) !== "good")) chosen = best;
  if (!chosen) return null;

  const embedUrl = buildDexScreenerEmbedUrl(chosen.pairId);
  const quoteSymbol = candidateQuoteSymbol(chosen);
  if (!embedUrl || !quoteSymbol) return null;
  return {
    pairId: chosen.pairId,
    dexId: chosen.dexId,
    pairUrl: buildDexScreenerPairUrl(chosen.pairId),
    embedUrl,
    quoteTokenAddress: chosen.quoteTokenAddress,
    quoteSymbol,
    priceUsd: chosen.lastPriceUsd,
    liquidityUsd: chosen.lastLiquidityUsd,
    volume24hUsd: chosen.lastVolume24hUsd,
    change24hPct: chosen.lastPriceChange24hPct,
    txns24h: candidateTxns24h(chosen),
    observedAt: chosen.lastSeenAt.toISOString(),
    quality: dexChartQuality(chosen),
    isExecutionPair: chosen.pairId === executionPairId,
  };
}

/**
 * Build the full source-explicit overview payload (§22). Reads PostgreSQL
 * (registry, DEX market state, selected-pair candidates, local candles) and
 * Valkey (RHJ universe) only — never an upstream provider.
 */
export function buildStocksOverviewPayload(
  chainId: number = STOCK_TOKEN_CHAIN_ID,
): Promise<StocksOverviewResponse> {
  return withMarketRevisions(chainId, "overview", () => loadStocksOverviewPayload(chainId));
}

async function loadStocksOverviewPayload(chainId: number): Promise<StocksOverviewResponse> {
  const tokens = await listActiveRhjStockTokens(chainId);
  const tokenAddresses = tokens.map(token => token.tokenAddress);
  const [universe, stateRows, researchIds, candidatesByToken] = await Promise.all([
    getCachedStockTokenRhjPriceUniverse(chainId),
    listDexMarketStates(chainId),
    equitySecurityIdsForTokenAddresses(chainId, tokenAddresses),
    getDexPairCandidatesByTokens(chainId, tokenAddresses),
  ]);
  const stateByToken = new Map(stateRows.map((row) => [row.tokenAddress.toLowerCase(), row]));
  const referenceByAddress = new Map(universe?.tokens.map(snapshot => [snapshot.tokenAddress.toLowerCase(), snapshot]));

  const pairRefs = tokens
    .map((token) => {
      const state = stateByToken.get(token.tokenAddress.toLowerCase());
      return state?.selectedPairId ? { tokenAddress: state.tokenAddress, pairId: state.selectedPairId } : null;
    })
    .filter((ref): ref is { tokenAddress: string; pairId: string } => ref !== null);

  const now = new Date();
  const sparklineSince = new Date(now.getTime() - 48 * 3_600_000);
  const [sparklineRows, change7dByPair] = await Promise.all([
    pairRefs.length > 0 ? getDexSparklinesForPairs(chainId, pairRefs, "1h", sparklineSince, now, 48) : Promise.resolve([]),
    pairRefs.length > 0
      ? getDexChange7dForPairs(chainId, pairRefs, "1h", now)
      : Promise.resolve(new Map<string, DexChange7dResult>()),
  ]);
  const sparklineByPair = new Map<string, Array<{ time: number; priceUsd: string }>>();
  for (const point of sparklineRows) {
    const key = `${point.tokenAddress.toLowerCase()}:${point.pairId}`;
    const list = sparklineByPair.get(key) ?? [];
    list.push({ time: Math.floor(point.bucketStart.getTime() / 1000), priceUsd: point.close });
    sparklineByPair.set(key, list);
  }

  const rows: StockTokenOverviewRow[] = tokens.map((token) => {
    const { tokenAddress } = token;
    const addressKey = tokenAddress.toLowerCase();
    const reference = referenceForSnapshot(referenceByAddress.get(addressKey), universe !== null, now);
    const state = stateByToken.get(addressKey) ?? null;
    const pairId = state?.selectedPairId;
    const candidate = pairId ? candidatesByToken.get(addressKey)?.find(row => row.pairId === pairId) ?? null : null;
    const pairKey = pairId ? `${addressKey}:${pairId}` : null;
    const change7dResult = pairKey ? change7dByPair.get(pairKey) : undefined;

    return {
      symbol: token.symbol,
      name: token.name,
      logoUrl: token.logoUrl,
      tokenAddress,
      uid: token.uid,
      researchSecurityId: researchIds.get(addressKey) ?? null,
      reference,
      dex: {
        ...dexMarketProjection(state, candidate, now.getTime()),
        change7dPct: change7dResult ? computeChangePct(change7dResult.latestClose, change7dResult.priorClose) : null,
        sparkline: (pairKey ? sparklineByPair.get(pairKey) : undefined) ?? [],
      },
    };
  });

  return {
    generatedAt: now.toISOString(),
    chainId,
    sources: {
      reference: "robinhood_rhj_rest",
      dexMarket: "dexscreener",
    },
    tokens: rows,
  };
}

function computeChangePct(latest: string, prior: string): string | null {
  const latestValue = candidateDecimal(latest);
  const priorValue = candidateDecimal(prior);
  if (!latestValue?.gt(0) || !priorValue?.gt(0)) return null;
  return latestValue.minus(priorValue).div(priorValue).mul(100).toDecimalPlaces(2).toFixed();
}

/** Warm the short-lived overview projection after a sweep. */
export async function rebuildStocksOverviewCache(chainId: number = STOCK_TOKEN_CHAIN_ID): Promise<number> {
  const started = performance.now();
  await getCachedStocksOverview(chainId);
  return performance.now() - started;
}

export async function getCachedStocksOverview(chainId: number = STOCK_TOKEN_CHAIN_ID): Promise<StocksOverviewResponse> {
  const payload = await marketProjection(chainId, "overview", {}, stocksOverviewResponseSchema, () => loadStocksOverviewPayload(chainId), value => {
    let deadline = Date.now() + OVERVIEW_FRESH_MS;
    for (const { reference, dex } of value.tokens) {
      if (reference.observedAt) {
        const observedAt = Date.parse(reference.observedAt);
        deadline = Math.min(deadline, observedAt + STOCK_TOKEN_RHJ_PRICE_CACHE_TTL_SECONDS * 1000);
        if (reference.sourceGeneratedAt && (reference.health === "healthy" || reference.health === "halted")) {
          deadline = Math.min(deadline, Math.min(observedAt, Date.parse(reference.sourceGeneratedAt)) + RHJ_MARKET_FRESH_MS);
        }
      }
      if (dex.status === "active" && dex.observedAt) deadline = Math.min(deadline, Date.parse(dex.observedAt) + DEX_MARKET_FRESH_MS);
    }
    return deadline;
  });
  const now = Date.now();
  for (const token of payload.tokens) {
    if ((token.reference.health === "healthy" || token.reference.health === "halted") &&
      (!token.reference.observedAt || !isRhjQuoteFresh(token.reference.sourceGeneratedAt, token.reference.observedAt, RHJ_MARKET_FRESH_MS, now))) {
      token.reference.health = "stale";
    }
    if (token.dex.status === "active" && !isDexMarketFresh(token.dex.observedAt, now)) token.dex.status = "stale";
  }
  return payload;
}

/**
 * Selected-pair DEX chart metadata + local fallback (§29-§30). Reads
 * PostgreSQL only — never DEX Screener. The embed URL is derived from the
 * known provider origin + chain slug + persisted pair id.
 */
export async function getStockTokenDexChartPayload(
  chainId: number = STOCK_TOKEN_CHAIN_ID,
  symbol: string,
): Promise<StockTokenDexChartResponse | null> {
  const token = await resolveRhjStockTokenBySymbol(chainId, symbol);
  if (!token) return null;
  const payload = await cachedChart(chainId, token.tokenAddress);
  const current = await resolveRhjStockTokenBySymbol(chainId, symbol);
  if (current?.tokenAddress.toLowerCase() !== payload.tokenAddress.toLowerCase()) throw new Error("Stock Token symbol binding changed; retry shortly");
  return payload;
}

/** Stable-address chart counterpart used by Equity Research. The caller
 * resolves its internal security ID to a canonical token deployment before
 * entering this service, so no research request ever joins through a ticker
 * or display symbol. */
export async function getStockTokenDexChartPayloadByAddress(
  chainId: number,
  tokenAddress: string,
): Promise<StockTokenDexChartResponse | null> {
  const token = await resolveRhjStockTokenByAddress(chainId, tokenAddress);
  if (!token) return null;
  return cachedChart(chainId, token.tokenAddress);
}

async function cachedChart(chainId: number, address: string): Promise<StockTokenDexChartResponse> {
  const to = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const payload = await marketProjection(chainId, "chart", { tokenAddress: address.toLowerCase(), to: to.toISOString(), range: "24h", interval: "1h", basis: "selected_execution_pair" }, stockTokenDexChartResponseSchema, async () => {
    const token = await resolveRhjStockTokenByAddress(chainId, address);
    if (!token) throw new Error("Stock Token is no longer in the active registry");
    return stockTokenDexChartPayloadForToken(chainId, token, to);
  }, value => value.status === "ready" && value.observedAt
    ? Date.parse(value.observedAt) + DEX_MARKET_FRESH_MS
    : Date.now() + (value.pair ? 60_000 : OVERVIEW_FRESH_MS));
  if (payload.status === "ready" && !isDexMarketFresh(payload.observedAt, Date.now())) payload.status = "stale";
  return payload;
}

async function stockTokenDexChartPayloadForToken(
  chainId: number,
  token: NonNullable<Awaited<ReturnType<typeof resolveRhjStockTokenByAddress>>>,
  to: Date,
): Promise<StockTokenDexChartResponse> {
  const state = await getSelectedDexPair(chainId, token.tokenAddress);
  if (!state || !state.selectedPairId) {
    return {
      chainId,
      observedAt: null,
      symbol: token.symbol,
      tokenAddress: token.tokenAddress,
      provider: "dexscreener",
      semantics: "dex_execution_market_price",
      status: state?.status === "unavailable" ? "unavailable" : "no_pair",
      pair: null,
      embedUrl: null,
      localFallback: { semantics: "sampled_dexscreener_execution_price", interval: "1h", observedAt: null, candles: [] },
    };
  }
  const [candidates, candles] = await Promise.all([
    getDexPairCandidates(chainId, token.tokenAddress),
    getDexChartFallback(chainId, state.tokenAddress, state.selectedPairId, "1h", new Date(to.getTime() - 24 * 3_600_000), to, 1_000),
  ]);
  const selected = candidates.find(candidate => candidate.pairId === state.selectedPairId) ?? null;
  const market = dexMarketProjection(state, selected, Date.now());
  const status = market.status === "active" ? "ready" : market.status === "stale" ? "stale" : "unavailable";

  return {
    chainId,
    observedAt: market.observedAt,
    symbol: token.symbol,
    tokenAddress: token.tokenAddress,
    provider: "dexscreener",
    semantics: "dex_execution_market_price",
    status,
    pair: selected
      ? {
          pairId: selected.pairId,
          dexId: market.dexId,
          pairUrl: market.pairUrl,
          liquidityUsd: selected.lastLiquidityUsd,
          volume24hUsd: selected.lastVolume24hUsd,
        }
      : null,
    embedUrl: buildDexScreenerEmbedUrl(state.selectedPairId),
    localFallback: {
      semantics: "sampled_dexscreener_execution_price",
      interval: "1h",
      observedAt: candles.at(-1)?.lastObservedAt.toISOString() ?? null,
      candles: candles.map((candle) => ({
        time: Math.floor(candle.bucketStart.getTime() / 1000),
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      })),
    },
  };
}

/**
 * Single-symbol reference + DEX market payload for
 * `/api/chain/stock-tokens/:symbol/price` (§45). Reads Valkey/PostgreSQL
 * only — never RHJ or DEX Screener.
 */
type ReferenceAndDexMarket = {
  symbol: string;
  tokenAddress: string;
  reference: StockTokenOverviewRow["reference"];
  dexMarket: StockTokenOverviewRow["dex"] | null;
  dexChartMarket: StockTokenDexChartMarket | null;
};

async function referenceAndDexMarketForToken(
  chainId: number,
  token: NonNullable<Awaited<ReturnType<typeof resolveRhjStockTokenByAddress>>>,
): Promise<ReferenceAndDexMarket> {
  const [snapshot, state, candidates] = await Promise.all([
    getCachedStockTokenRhjPrice(chainId, token.symbol),
    getSelectedDexPair(chainId, token.tokenAddress),
    getDexPairCandidates(chainId, token.tokenAddress),
  ]);
  const boundSnapshot = snapshot && snapshot.tokenAddress.toLowerCase() === token.tokenAddress.toLowerCase() ? snapshot : undefined;
  const referenceReady = boundSnapshot !== undefined || (await getCachedStockTokenRhjPriceUniverse(chainId)) !== null;
  const reference = referenceForSnapshot(boundSnapshot, referenceReady, new Date());
  const selected = state?.selectedPairId ? candidates.find(candidate => candidate.pairId === state.selectedPairId) ?? null : null;
  const dexMarket = state
    ? { ...dexMarketProjection(state, selected, Date.now()), change7dPct: null, sparkline: [] }
    : null;
  const dexChartMarket = stockTokenDexChartMarketFromCandidates(candidates, state?.selectedPairId ?? null);

  return {
    symbol: token.symbol,
    tokenAddress: token.tokenAddress,
    reference,
    dexMarket,
    dexChartMarket,
  };
}

export async function getStockTokenReferenceAndDexMarket(
  chainId: number = STOCK_TOKEN_CHAIN_ID,
  symbol: string,
): Promise<ReferenceAndDexMarket | null> {
  return withMarketRevisions(chainId, "detail", async () => {
    const token = await resolveRhjStockTokenBySymbol(chainId, symbol);
    return token ? referenceAndDexMarketForToken(chainId, token) : null;
  });
}

export async function getStockTokenReferenceAndDexMarketByAddress(
  chainId: number,
  tokenAddress: string,
): Promise<ReferenceAndDexMarket | null> {
  return withMarketRevisions(chainId, "detail", async () => {
    const token = await resolveRhjStockTokenByAddress(chainId, tokenAddress);
    return token ? referenceAndDexMarketForToken(chainId, token) : null;
  });
}
