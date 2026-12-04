/**
 * DEX Screener Stock Token market service (§10-§18, §31-§33). Owns pool
 * discovery, pair eligibility, selected-pair state, pair-switch policy, DEX
 * metric sampling and local candle creation.
 *
 * Rules that are enforced here and nowhere else:
 *  - Only canonical Stock Token / canonical USDG pairs are eligible for the
 *    execution-market selection (address identity, never ticker symbols).
 *    Additional trusted Stock-Token/WETH pools are retained as chart candidates
 *    so the UI can use a materially more active DEX market for history without
 *    ever changing the canonical USDG execution pair.
 *  - `pairId` is an opaque provider identifier, never an EVM address.
 *  - Pools are ranked deterministically; no DEX is preferred by name.
 *  - The selected pair is persisted and only replaced by the hysteresis
 *    policy — pair switching never merges two pools into a synthetic series.
 *  - DEX Screener REST calls are server-side only (worker), paced through the
 *    provider-wide token bucket shared with discovery.
 *  - DEX unavailability never changes the RHJ reference health; RHJ
 *    unavailability never promotes the DEX price to a reference value.
 */
import { getAddress, isAddress, type Address } from "viem";
import { Decimal } from "decimal.js";
import {
  DEXSCREENER_ROBINHOOD_CHAIN_SLUG,
  getEnv,
  stockTokenDexDiscoveryLockKey,
  stockTokenDexRetentionLockKey,
  stockTokenDexSampleLockKey,
} from "@robinhood-agent/config";
import { getCacheRedis } from "@robinhood-agent/queue";
import {
  DEX_CANDLE_INTERVALS,
  dexBucketStartFor,
  getSelectedDexPair,
  listActiveRhjStockTokens,
  listDexMarketStates,
  markDexPairDiscoveryFailure,
  pruneDexCandles,
  STOCK_TOKEN_CHAIN_ID,
  db,
  upsertDexMarketStates,
  upsertDexPairCandidates,
  upsertDexPairCurrentStates,
  upsertDexPriceCandles,
  upsertSelectedDexPair,
  type DexMarketStateRow,
  type DexMarketStateUpsertRow,
  type DexCandleUpsert,
  type DexPairCandidateInput,
  type DexPairCurrentStateUpsert,
} from "@robinhood-agent/db";
import {
  ROBINHOOD_CHAIN_USDG,
  ROBINHOOD_CHAIN_WETH,
  dexScreenerClient,
  validateDexScreenerPairUrl,
  type DexScreenerPair,
} from "@robinhood-agent/robinhood-chain";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "stock-token-dex-market" });

/** Bounded-concurrency mapper: never issues more than `concurrency` at once. */
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!);
    }
  }
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => run());
  await Promise.all(runners);
  return results;
}

/** Consecutive discovery cycles with a selected pair but no usable price. */
const PAIR_SWITCH_NO_PRICE_CYCLES = 2;

function marketStateCounter(state: DexMarketStateRow, key: string): number {
  const value = Number(state.metadata[key] ?? 0);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

// ---------------------------------------------------------------------------
// Eligibility (§11)
// ---------------------------------------------------------------------------

function isValidEthereumAddress(value: string): boolean {
  return isAddress(value, { strict: false });
}

const DATABASE_NUMERIC_ABSOLUTE_LIMIT = new Decimal("1e26");

/** PostgreSQL numeric(50, 24) admits at most 26 integer digits. Provider
 * outliers outside that domain are unusable market evidence, not a reason to
 * abort persistence for every other candidate in the batch. */
function databaseNumeric(value: Decimal.Value | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const decimal = new Decimal(value);
    if (!decimal.isFinite()) return null;
    const rounded = decimal.toDecimalPlaces(24);
    if (rounded.abs().gte(DATABASE_NUMERIC_ABSOLUTE_LIMIT)) return null;
    return rounded.toFixed();
  } catch {
    return null;
  }
}

/** Canonical pair identity is independent of whether the provider happened
 * to return a usable price in this discovery response. Keeping those concepts
 * separate is important for pair-switch hysteresis: a transient missing price
 * must not look like the selected pool disappeared. */
function isCanonicalStockUsdGPair(pair: DexScreenerPair, stockToken: Address): boolean {
  if (pair.chainId !== DEXSCREENER_ROBINHOOD_CHAIN_SLUG) return false;
  if (!pair.pairAddress || pair.pairAddress.length === 0) return false;
  if (!isValidEthereumAddress(pair.baseToken.address) || !isValidEthereumAddress(pair.quoteToken.address)) {
    return false;
  }
  if (getAddress(pair.baseToken.address) !== getAddress(stockToken)) return false;
  if (getAddress(pair.quoteToken.address) !== getAddress(ROBINHOOD_CHAIN_USDG)) return false;
  return true;
}

function pairHasUsablePrice(pair: DexScreenerPair): boolean {
  const price = databaseNumeric(pair.priceUsd);
  return price !== null && new Decimal(price).gt(0);
}

/**
 * A DEX pair is eligible for sampling/ranking only when canonical identity and
 * a usable positive execution price are both present (§11).
 */
function isEligibleStockUsdGPair(pair: DexScreenerPair, stockToken: Address): boolean {
  return isCanonicalStockUsdGPair(pair, stockToken) && pairHasUsablePrice(pair);
}

/**
 * Pair that is safe to use as a DEX Screener historical-chart candidate.
 * DEX Screener's `priceUsd` is the USD value of `baseToken`, therefore the
 * Stock Token must be the base side. Chart candidates are limited to Archer's
 * canonical USDG/WETH quote assets so a wash-traded arbitrary-token pool can
 * never displace the execution market in the customer-facing chart.
 */
function isChartableStockPair(pair: DexScreenerPair, stockToken: Address): boolean {
  if (pair.chainId !== DEXSCREENER_ROBINHOOD_CHAIN_SLUG) return false;
  if (!pair.pairAddress || pair.pairAddress.length === 0) return false;
  if (!isValidEthereumAddress(pair.baseToken.address) || !isValidEthereumAddress(pair.quoteToken.address)) {
    return false;
  }
  if (getAddress(pair.baseToken.address) !== getAddress(stockToken)) return false;
  const quoteToken = getAddress(pair.quoteToken.address);
  if (quoteToken !== ROBINHOOD_CHAIN_USDG && quoteToken !== ROBINHOOD_CHAIN_WETH) return false;
  return pairHasUsablePrice(pair);
}

// ---------------------------------------------------------------------------
// Deterministic selection (§12)
// ---------------------------------------------------------------------------

function pairLiquidityUsd(pair: DexScreenerPair): Decimal | null {
  const value = pair.liquidity?.usd ?? null;
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return new Decimal(String(value));
}

function pairVolume24hUsd(pair: DexScreenerPair): Decimal | null {
  const value = pair.volume?.["h24"] ?? null;
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return new Decimal(String(value));
}

function pairTxns24h(pair: DexScreenerPair): Decimal | null {
  const buys = pair.txns?.["h24"]?.buys;
  const sells = pair.txns?.["h24"]?.sells;
  const buysValue = buys === undefined || buys === null ? 0 : buys;
  const sellsValue = sells === undefined || sells === null ? 0 : sells;
  if (buys === undefined && sells === undefined) return null;
  return new Decimal(buysValue).plus(sellsValue);
}

function pairCreatedAtMs(pair: DexScreenerPair): number | null {
  const value = pair.pairCreatedAt;
  return value != null && value >= 0 && value <= 8.64e15 ? value : null;
}

/**
 * Rank eligible Stock Token/USDG pools lexicographically (§12):
 *  1. highest liquidity.usd        (missing values rank lower)
 *  2. highest volume.h24
 *  3. highest txns.h24 buys+sells
 *  4. oldest pairCreatedAt
 *  5. lexicographically smallest pairId (final deterministic tie breaker)
 */
function selectBestStockUsdGPair(candidates: DexScreenerPair[]): DexScreenerPair | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    const liquidityA = pairLiquidityUsd(a);
    const liquidityB = pairLiquidityUsd(b);
    if (liquidityA !== null && liquidityB === null) return -1;
    if (liquidityB !== null && liquidityA === null) return 1;
    if (liquidityA !== null && liquidityB !== null && !liquidityA.eq(liquidityB)) return liquidityB.cmp(liquidityA);

    const volumeA = pairVolume24hUsd(a);
    const volumeB = pairVolume24hUsd(b);
    if (volumeA !== null && volumeB === null) return -1;
    if (volumeB !== null && volumeA === null) return 1;
    if (volumeA !== null && volumeB !== null && !volumeA.eq(volumeB)) return volumeB.cmp(volumeA);

    const txnsA = pairTxns24h(a);
    const txnsB = pairTxns24h(b);
    if (txnsA !== null && txnsB === null) return -1;
    if (txnsB !== null && txnsA === null) return 1;
    if (txnsA !== null && txnsB !== null && !txnsA.eq(txnsB)) return txnsB.cmp(txnsA);

    const createdA = pairCreatedAtMs(a);
    const createdB = pairCreatedAtMs(b);
    if (createdA !== null && createdB === null) return -1;
    if (createdB !== null && createdA === null) return 1;
    if (createdA !== null && createdB !== null && createdA !== createdB) return createdA - createdB;

    return a.pairAddress.localeCompare(b.pairAddress);
  });
  return sorted[0]!;
}

// ---------------------------------------------------------------------------
// Distributed locks (§19)
// ---------------------------------------------------------------------------

async function acquireLock(key: string, ttlSeconds = 600): Promise<string | null> {
  const redis = getCacheRedis();
  const token = `${process.pid}-${crypto.randomUUID()}`;
  const result = await redis.set(key, token, "EX", ttlSeconds, "NX");
  return result === "OK" ? token : null;
}

async function releaseLock(key: string, token: string | null): Promise<void> {
  if (!token) return;
  const redis = getCacheRedis();
  await redis.call("DELEX", key, "IFEQ", token).catch(() => {
    log.warn("DEX market lock release failed; the lease will expire");
  });
}

// ---------------------------------------------------------------------------
// Candidate conversion (§14.1)
// ---------------------------------------------------------------------------

function toCandidateInput(pair: DexScreenerPair): DexPairCandidateInput {
  const createdAt = pairCreatedAtMs(pair);
  return {
    pairId: pair.pairAddress,
    dexId: pair.dexId ?? null,
    pairUrl: validateDexScreenerPairUrl(pair.url ?? null),
    baseTokenAddress: getAddress(pair.baseToken.address),
    quoteTokenAddress: getAddress(pair.quoteToken.address),
    labels: pair.labels ?? null,
    pairCreatedAt: createdAt === null ? null : new Date(createdAt),
    lastPriceUsd: databaseNumeric(pair.priceUsd),
    lastLiquidityUsd: databaseNumeric(pair.liquidity?.usd),
    lastVolume24hUsd: databaseNumeric(pair.volume?.["h24"]),
    lastPriceChange24hPct: databaseNumeric(pair.priceChange?.["h24"]),
    lastTxns24h:
      pair.txns?.["h24"] !== undefined
        ? { buys: pair.txns["h24"]?.buys ?? null, sells: pair.txns["h24"]?.sells ?? null }
        : null,
  };
}

// ---------------------------------------------------------------------------
// Pair-switch policy (§13)
// ---------------------------------------------------------------------------

interface SwitchDecision {
  switchPair: boolean;
  reason: string | null;
}

/**
 * Hysteresis: keep the persisted selected pair unless one of the conditions
 * holds. `currentPair` is the structurally canonical selected pool observed in
 * this discovery cycle, even when its price field is temporarily unavailable;
 * `challenger` is the best fully usable candidate.
 */
function decidePairSwitch(
  current: DexMarketStateRow,
  currentPair: DexScreenerPair | null,
  challenger: DexScreenerPair | null,
  env: ReturnType<typeof getEnv>,
): SwitchDecision {
  if (!current.selectedPairId) return { switchPair: true, reason: "current-pair-absent" };

  if (!currentPair) {
    // A genuinely absent/non-canonical selected pool switches immediately.
    // A present pool with a temporarily missing price is handled separately
    // below so the no-price hysteresis is actually reachable.
    return { switchPair: true, reason: "current-pair-absent" };
  }

  if (!pairHasUsablePrice(currentPair)) {
    // Likewise, a single provider payload without price is not enough evidence
    // to throw away the selected pool and its local history.
    const cycles = marketStateCounter(current, "consecutiveNoPriceCycles") + 1;
    if (cycles >= PAIR_SWITCH_NO_PRICE_CYCLES) {
      return { switchPair: true, reason: "current-pair-no-price" };
    }
    return { switchPair: false, reason: null };
  }

  if (!challenger || challenger.pairAddress === current.selectedPairId) {
    return { switchPair: false, reason: null };
  }
  // D: challenger liquidity >= current liquidity x ratio.
  const challengerLiquidity = pairLiquidityUsd(challenger);
  const currentLiquidity = pairLiquidityUsd(currentPair);
  if (
    challengerLiquidity !== null &&
    currentLiquidity !== null &&
    currentLiquidity.isPositive() &&
    challengerLiquidity.gte(currentLiquidity.mul(env.STOCK_TOKEN_DEX_PAIR_SWITCH_RATIO))
  ) {
    return { switchPair: true, reason: "challenger-liquidity-advantage" };
  }
  return { switchPair: false, reason: null };
}

// ---------------------------------------------------------------------------
// Full pair discovery (§10, §18) — hourly
// ---------------------------------------------------------------------------

interface DexPairDiscoveryResult {
  skipped: boolean;
  reason?: string;
  durationMs: number;
  tokensSeen: number;
  apiRequests: number;
  pairsSeen: number;
  canonicalUsdGPairs: number;
  tokensWithEligiblePair: number;
  tokensWithoutPair: number;
  selectedPairs: number;
  pairSwitches: number;
  rateLimitedRequests: number;
  individualFailures: number;
}

function skippedDiscovery(reason: string): DexPairDiscoveryResult {
  return {
    skipped: true,
    reason,
    durationMs: 0,
    tokensSeen: 0,
    apiRequests: 0,
    pairsSeen: 0,
    canonicalUsdGPairs: 0,
    tokensWithEligiblePair: 0,
    tokensWithoutPair: 0,
    selectedPairs: 0,
    pairSwitches: 0,
    rateLimitedRequests: 0,
    individualFailures: 0,
  };
}

/**
 * Run one full DEX pair-discovery sweep (§18): `/token-pairs/v1` per active
 * canonical RHJ Stock Token, eligibility filtering, candidate persistence,
 * deterministic selection with pair-switch hysteresis, and structured logs.
 * Paced by the shared provider token bucket; the Valkey lock guarantees a
 * single discovery sweep at a time.
 */
export async function refreshStockTokenDexPairs(
  chainId: number = STOCK_TOKEN_CHAIN_ID,
): Promise<DexPairDiscoveryResult> {
  const env = getEnv();
  const started = Date.now();
  const lockToken = await acquireLock(stockTokenDexDiscoveryLockKey(chainId));
  if (!lockToken) return skippedDiscovery("discovery-already-running");

  let apiRequests = 0;
  let pairsSeen = 0;
  let canonicalUsdGPairs = 0;
  let tokensWithEligiblePair = 0;
  let tokensWithoutPair = 0;
  let selectedPairs = 0;
  let pairSwitches = 0;
  let rateLimitedRequests = 0;
  let individualFailures = 0;

  try {
    const tokens = await listActiveRhjStockTokens(chainId);
    await mapWithConcurrency(tokens, 4, async (token) => {
      const tokenAddress = getAddress(token.tokenAddress);
      let discovered: DexScreenerPair[];
      let observedAt: Date;
      const attemptedAt = new Date();
      try {
        const { observation } = await dexScreenerClient.getTokenPairsObservation(DEXSCREENER_ROBINHOOD_CHAIN_SLUG, tokenAddress, { mode: "sample" });
        discovered = observation.payload;
        observedAt = new Date(observation.originObservedAt);
        apiRequests += 1;
      } catch (error) {
        individualFailures += 1;
        if (error instanceof Error && error.message.includes("429")) rateLimitedRequests += 1;
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
        await markDexPairDiscoveryFailure(chainId, tokenAddress, token.symbol, message, attemptedAt);
        log.warn({ symbol: token.symbol, error: message }, "DEX pair discovery failed for Stock Token");
        return;
      }

      pairsSeen += discovered.length;
      const canonical = discovered.filter(pair => isCanonicalStockUsdGPair(pair, tokenAddress));
      const eligible = canonical.filter(pairHasUsablePrice);
      canonicalUsdGPairs += eligible.length;
      const challenger = selectBestStockUsdGPair(eligible);
      const candidates = discovered.filter(pair => isChartableStockPair(pair, tokenAddress)).map(toCandidateInput);

      // Decide against the latest selection and publish both surfaces in one
      // transaction. A sample must never see a new selection without its pair.
      const transition = await db.transaction(async tx => {
        const current = await getSelectedDexPair(chainId, tokenAddress, tx);
        if (current?.lastObservedAt && observedAt <= current.lastObservedAt) return null;

        const currentPair = current?.selectedPairId ? canonical.find(pair => pair.pairAddress === current.selectedPairId) ?? null : null;
        const decision = current?.selectedPairId ? decidePairSwitch(current, currentPair, challenger, env) : null;
        const selected = decision && !decision.switchPair ? currentPair : challenger;
        const selectedPairId = selected?.pairAddress ?? null;
        const changed = selectedPairId !== (current?.selectedPairId ?? null);
        const usable = selected !== null && pairHasUsablePrice(selected);
        const status = usable ? "active" : selected ? "stale" : "no_pair";
        const selectionReason = changed
          ? decision?.reason ?? (current?.selectionVersion ? "selection-restored" : "initial-selection")
          : current?.selectionReason ?? null;

        const accepted = await upsertSelectedDexPair(chainId, tokenAddress, {
          symbol: token.symbol,
          selectedPairId,
          selectedDexId: selected?.dexId ?? (changed ? null : current?.selectedDexId ?? null),
          selectionVersion: (current?.selectionVersion ?? 0) + (changed ? 1 : 0),
          selectionReason,
          selectedAt: changed ? observedAt : current?.selectedAt ?? null,
          lastPairSwitchAt: changed && current?.selectedPairId ? observedAt : null,
          status,
          lastObservedAt: observedAt,
          lastSuccessAt: usable ? observedAt : changed ? null : current?.lastSuccessAt ?? null,
          metadata: {
            ...current?.metadata,
            consecutiveNoPriceCycles: !usable && selected && current ? marketStateCounter(current, "consecutiveNoPriceCycles") + 1 : 0,
          },
        }, tx);
        if (!accepted) return null;
        await upsertDexPairCandidates(chainId, tokenAddress, candidates, observedAt, tx);
        return { usable, selectedPairId, previousPairId: current?.selectedPairId ?? null, selectionReason };
      });
      if (!transition) return;
      if (transition.usable) tokensWithEligiblePair += 1;
      else tokensWithoutPair += 1;
      if (transition.selectedPairId) selectedPairs += 1;
      if (transition.previousPairId && transition.selectedPairId !== transition.previousPairId) {
        pairSwitches += 1;
        log.info({
          symbol: token.symbol,
          oldPairId: transition.previousPairId,
          newPairId: transition.selectedPairId,
          reason: transition.selectionReason,
          selectedAt: observedAt.toISOString(),
        }, "stock token DEX pair switched");
      }
    });

    const result: DexPairDiscoveryResult = {
      skipped: false,
      durationMs: Date.now() - started,
      tokensSeen: tokens.length,
      apiRequests,
      pairsSeen,
      canonicalUsdGPairs,
      tokensWithEligiblePair,
      tokensWithoutPair,
      selectedPairs,
      pairSwitches,
      rateLimitedRequests,
      individualFailures,
    };
    const coverageRatio = tokens.length > 0 ? tokensWithEligiblePair / tokens.length : 0;
    log.info(
      {
        component: "stock-token-dex-market",
        ...result,
        dexPairCoverageRatio: coverageRatio,
      },
      "stock token DEX pair discovery sweep complete",
    );
    return result;
  } finally {
    await releaseLock(stockTokenDexDiscoveryLockKey(chainId), lockToken);
  }
}

// ---------------------------------------------------------------------------
// Current-state sampling (§17) — every minute
// ---------------------------------------------------------------------------

interface DexMarketSampleResult {
  skipped: boolean;
  reason?: string;
  durationMs: number;
  tokensSeen: number;
  batchRequests: number;
  pairsUpdated: number;
  missingSelectedPairs: number;
  fallbackPairRequests: number;
  candlesUpdated1m: number;
  candlesUpdated5m: number;
  candlesUpdated1h: number;
  candlesUpdated1d: number;
  individualFailures: number;
}

function skippedSample(reason: string): DexMarketSampleResult {
  return {
    skipped: true,
    reason,
    durationMs: 0,
    tokensSeen: 0,
    batchRequests: 0,
    pairsUpdated: 0,
    missingSelectedPairs: 0,
    fallbackPairRequests: 0,
    candlesUpdated1m: 0,
    candlesUpdated5m: 0,
    candlesUpdated1h: 0,
    candlesUpdated1d: 0,
    individualFailures: 0,
  };
}

/**
 * Run one DEX market sweep (§17, §18): the batched `/tokens/v1` endpoint is
 * the preferred normal sampling path (the whole Stock Token universe becomes
 * a handful of requests). The selected pair is never switched here — if it is
 * absent from the batched response it is fetched explicitly through the pair
 * endpoint; on failure the last-known-good state stays intact and the hourly
 * discovery process decides whether the pair should change.
 */
export async function sampleStockTokenDexMarket(
  chainId: number = STOCK_TOKEN_CHAIN_ID,
): Promise<DexMarketSampleResult> {
  const started = Date.now();
  const lockToken = await acquireLock(stockTokenDexSampleLockKey(chainId));
  if (!lockToken) return skippedSample("sample-already-running");

  let batchRequests = 0;
  let pairsUpdated = 0;
  let missingSelectedPairs = 0;
  let fallbackPairRequests = 0;
  let candlesUpdated1m = 0;
  let candlesUpdated5m = 0;
  let candlesUpdated1h = 0;
  let candlesUpdated1d = 0;
  let individualFailures = 0;
  const pendingCandles: DexCandleUpsert[] = [];

  try {
    const tokens = await listActiveRhjStockTokens(chainId);
    const tokenAddresses = tokens.map((token) => getAddress(token.tokenAddress));
    const pairsByBaseToken = new Map<string, Map<string, { pair: DexScreenerPair; observedAt: string }>>();
    if (tokenAddresses.length > 0) {
      try {
        const observations = await dexScreenerClient.getObservedPairsForTokens(DEXSCREENER_ROBINHOOD_CHAIN_SLUG, tokenAddresses, { mode: "sample" });
        for (const observation of observations) {
          const { pair, observedAt } = observation;
          if (!isValidEthereumAddress(pair.baseToken.address)) continue;
          const key = pair.baseToken.address.toLowerCase();
          let byPair = pairsByBaseToken.get(key);
          if (!byPair) {
            byPair = new Map<string, { pair: DexScreenerPair; observedAt: string }>();
            pairsByBaseToken.set(key, byPair);
          }
          const previous = byPair.get(pair.pairAddress);
          if (!previous || observedAt > previous.observedAt) byPair.set(pair.pairAddress, observation);
        }
        batchRequests += Math.ceil(tokenAddresses.length / 30);
      } catch (error) {
        individualFailures += 1;
        log.warn(
          { error: error instanceof Error ? error.message : String(error) },
          "DEX market batch sample failed; continuing per-token",
        );
      }
    }

    // One batched read of every persisted market-state row instead of one
    // getSelectedDexPair query per token.
    const stateRows = await listDexMarketStates(chainId);
    const stateByToken = new Map(stateRows.map((row) => [row.tokenAddress.toLowerCase(), row]));

    // Accumulate the two per-token DB writes (candidate current-state refresh
    // + selected-pair market state) and flush them as one multi-row upsert
    // each after the loop, instead of two statements per token per minute.
    const pendingCurrentStates: DexPairCurrentStateUpsert[] = [];
    const pendingMarketStates: DexMarketStateUpsertRow[] = [];
    for (const token of tokens) {
      const tokenAddress = getAddress(token.tokenAddress);
      const state = stateByToken.get(tokenAddress.toLowerCase()) ?? null;
      if (!state?.selectedPairId) {
        // No selected pair yet: nothing to sample; discovery owns selection.
        continue;
      }
      const selectedPairId = state.selectedPairId;
      let sample = pairsByBaseToken.get(tokenAddress.toLowerCase())?.get(selectedPairId);
      if (!sample) {
        // Selected pair missing from the batched response: fetch explicitly
        // (§17). On failure leave the last-known-good state intact.
        missingSelectedPairs += 1;
        try {
          const { observation } = await dexScreenerClient.getPairObservation(DEXSCREENER_ROBINHOOD_CHAIN_SLUG, selectedPairId, { mode: "sample" });
          const pair = observation.payload?.pairs?.[0];
          if (pair) sample = { pair, observedAt: observation.originObservedAt };
          fallbackPairRequests += 1;
        } catch (error) {
          individualFailures += 1;
          log.warn(
            {
              symbol: token.symbol,
              pairId: selectedPairId,
              error: error instanceof Error ? error.message : String(error),
            },
            "DEX selected-pair fallback fetch failed; keeping last-known-good state",
          );
        }
      }
      if (!sample) continue;
      const { pair } = sample;
      const observedAt = new Date(sample.observedAt);
      if (state.selectedAt && observedAt < state.selectedAt) continue;

      if (!isEligibleStockUsdGPair(pair, tokenAddress)) {
        // The persisted pair is no longer eligible — leave it for the hourly
        // discovery process; the fast sampler never switches pools.
        continue;
      }

      const priceUsd = databaseNumeric(pair.priceUsd);
      if (priceUsd === null) continue;
      const createdAt = pairCreatedAtMs(pair);

      pendingCurrentStates.push({
        chainId,
        tokenAddress,
        pairId: selectedPairId,
        dexId: pair.dexId ?? null,
        baseTokenAddress: getAddress(pair.baseToken.address),
        quoteTokenAddress: getAddress(pair.quoteToken.address),
        pairCreatedAt: createdAt === null ? null : new Date(createdAt),
        priceUsd,
        liquidityUsd: databaseNumeric(pair.liquidity?.usd),
        volume24hUsd: databaseNumeric(pair.volume?.["h24"]),
        priceChange24hPct: databaseNumeric(pair.priceChange?.["h24"]),
        txns24h:
          pair.txns?.["h24"] !== undefined
            ? { buys: pair.txns["h24"]?.buys ?? null, sells: pair.txns["h24"]?.sells ?? null }
            : null,
        seenAt: observedAt,
      });

      // Local sampled candles (§15): accumulate all buckets, then upsert them
      // in one batched statement after the loop instead of one per token.
      const candles = DEX_CANDLE_INTERVALS.map(({ interval, seconds }) => ({
        chainId,
        tokenAddress,
        pairId: selectedPairId,
        interval,
        bucketStart: dexBucketStartFor(observedAt, seconds),
        priceUsd,
        observedAt,
      }));
      pendingCandles.push(...candles);

      pendingMarketStates.push({
        chainId,
        tokenAddress,
        symbol: token.symbol,
        selectedPairId: state.selectedPairId,
        selectedDexId: state.selectedDexId,
        selectionVersion: state.selectionVersion,
        selectionReason: state.selectionReason,
        selectedAt: state.selectedAt,
        status: "active",
        lastObservedAt: observedAt,
        lastSuccessAt: observedAt,
        metadata: state.metadata,
      });
    }

    await db.transaction(async tx => {
      const accepted = new Set((await upsertDexMarketStates(pendingMarketStates, tx)).map(row => row.tokenAddress));
      pairsUpdated = accepted.size;
      if (accepted.size === 0) return;
      await upsertDexPairCurrentStates(pendingCurrentStates.filter(row => accepted.has(row.tokenAddress)), tx);
      const acceptedCandles = pendingCandles.filter(row => accepted.has(row.tokenAddress));
      for (const { interval } of await upsertDexPriceCandles(acceptedCandles, tx)) {
        switch (interval) {
          case "1m": candlesUpdated1m += 1; break;
          case "5m": candlesUpdated5m += 1; break;
          case "1h": candlesUpdated1h += 1; break;
          case "1d": candlesUpdated1d += 1; break;
        }
      }
    });

    const result: DexMarketSampleResult = {
      skipped: false,
      durationMs: Date.now() - started,
      tokensSeen: tokens.length,
      batchRequests,
      pairsUpdated,
      missingSelectedPairs,
      fallbackPairRequests,
      candlesUpdated1m,
      candlesUpdated5m,
      candlesUpdated1h,
      candlesUpdated1d,
      individualFailures,
    };
    log.info(
      {
        component: "stock-token-dex-market",
        ...result,
      },
      "stock token DEX market sample complete",
    );
    return result;
  } finally {
    await releaseLock(stockTokenDexSampleLockKey(chainId), lockToken);
  }
}

// ---------------------------------------------------------------------------
// Candle retention (§16) — daily
// ---------------------------------------------------------------------------

interface DexCandleRetentionResult {
  skipped: boolean;
  reason?: string;
  durationMs: number;
  pruned1m: number;
  pruned5m: number;
  pruned1h: number;
}

/**
 * Run daily retention over locally sampled candles (§16, §61 of the Terminal
 * spec): 1m -> STOCK_TOKEN_TERMINAL_1M_RETENTION_DAYS, 5m -> 14 days,
 * 1h -> 400 days, 1d -> indefinitely. Keeps database growth bounded while
 * preserving enough data for sparklines, 7-day change and the local fallback.
 */
export async function pruneStockTokenDexCandles(
  chainId: number = STOCK_TOKEN_CHAIN_ID,
): Promise<DexCandleRetentionResult> {
  const env = getEnv();
  const started = Date.now();
  const lockToken = await acquireLock(stockTokenDexRetentionLockKey(chainId), 3_600);
  if (!lockToken)
    return {
      skipped: true,
      reason: "retention-already-running",
      durationMs: 0,
      pruned1m: 0,
      pruned5m: 0,
      pruned1h: 0,
    };

  try {
    const now = new Date();
    const keep1m = new Date(now.getTime() - env.STOCK_TOKEN_TERMINAL_1M_RETENTION_DAYS * 86_400_000);
    const keep5m = new Date(now.getTime() - env.STOCK_TOKEN_DEX_5M_RETENTION_DAYS * 86_400_000);
    const keep1h = new Date(now.getTime() - env.STOCK_TOKEN_DEX_1H_RETENTION_DAYS * 86_400_000);
    const [pruned1m, pruned5m, pruned1h] = await Promise.all([
      pruneDexCandles(chainId, "1m", keep1m),
      pruneDexCandles(chainId, "5m", keep5m),
      pruneDexCandles(chainId, "1h", keep1h),
    ]);
    const result: DexCandleRetentionResult = {
      skipped: false,
      durationMs: Date.now() - started,
      pruned1m,
      pruned5m,
      pruned1h,
    };
    log.info({ component: "stock-token-dex-market", ...result }, "stock token DEX candle retention complete");
    return result;
  } finally {
    await releaseLock(stockTokenDexRetentionLockKey(chainId), lockToken);
  }
}
