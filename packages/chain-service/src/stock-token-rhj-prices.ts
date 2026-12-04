/**
 * Robinhood RHJ live underlying-quote pipeline — the AUTHORITATIVE Stock
 * Token reference-price source (§6, §13-§23, §40-§41).
 *
 * The Stocks workspace reference value is:
 *
 *   Current Stock Token reference value
 *     = RHJ underlying midpoint × currentMultiplier
 *
 * RHJ `/prices/{symbol}` returns raw underlying-equity bid/ask;
 * `currentMultiplier` comes from RHJ `/assets` via the persisted registry.
 * Archer derives the Stock Token-equivalent reference value and health model
 * centrally in `buildStockTokenReferencePrice`, which every consumer uses
 * (`/stocks`, `/api/stocks/:symbol/prices`,
 * `/api/chain/stock-tokens/:symbol/price`, agent `getStockTokenPrice`,
 * price automations).
 *
 * The worker runs one global sweep approximately every
 * `STOCK_TOKEN_RHJ_PRICE_SAMPLE_SECONDS` seconds:
 *
 *   lock -> load active canonical RHJ Stock Tokens (PostgreSQL registry) ->
 *   RHJ /prices/{symbol} per symbol (shared 60 req/s token bucket) ->
 *   validated snapshot per symbol into Valkey (5-minute TTL) ->
 *   aggregate universe cache + metrics + one structured completion log
 *
 * The web BFF never calls RHJ: it reads PostgreSQL (registry resolution) and
 * Valkey (snapshots) only. RHJ observations are ephemeral current-state data
 * and are never written into the (retired) `stock_token_price_candle` or
 * `stock_token_oracle_round` tables.
 *
 * RHJ values and DEX execution prices must never be represented as the same
 * series: RHJ is the reference value, DEX Screener is the execution market.
 */
import { z } from "zod";
import {
  stockTokenRhjPriceCacheKey,
  stockTokenRhjPriceMetricKey,
  stockTokenRhjPriceSweepLockKey,
  stockTokenRhjPriceUniverseCacheKey,
  STOCK_TOKEN_RHJ_PRICE_CACHE_TTL_SECONDS,
  STOCK_TOKEN_RHJ_PRICE_FRESH_THRESHOLD_SECONDS,
  STOCK_TOKEN_RHJ_PRICE_UNIVERSE_CACHE_TTL_SECONDS,
} from "@robinhood-agent/config";
import { getCacheRedis, getReadCacheRedis } from "@robinhood-agent/queue";
import {
  listActiveRhjStockTokens,
  resolveRhjStockTokenBySymbol,
  readExternalRevision,
  STOCK_TOKEN_CHAIN_ID,
  type ActiveRhjStockToken,
} from "@robinhood-agent/db";
import { rhjClient, type RhjStockTokenPrice } from "@robinhood-agent/robinhood-chain";
import { decimal } from "@robinhood-agent/shared";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "stock-token-rhj-prices" });

/** Bounded parallel RHJ symbol fetches per sweep (§21): 8-12 simultaneous tasks. */
const RHJ_PRICE_SWEEP_CONCURRENCY = 12;

// ---------------------------------------------------------------------------
// Public types (§14, §23, §27, §36)
// ---------------------------------------------------------------------------

export const rhjQuoteFreshnessSchema = z.enum(["fresh", "stale"]);
export type RhjQuoteFreshness = z.infer<typeof rhjQuoteFreshnessSchema>;

/** The cached snapshot shape (§14). Derived values are NOT stored — Archer
 * computes mid/spread/spreadBps/token-equivalent/freshness when building the
 * API response so the cache stays a close representation of the source
 * observation. */
const cachedRhjPriceSnapshotSchema = z.object({
  // Reject pre-deployment-binding snapshots left by an older worker.
  version: z.literal(2),
  registryRevision: z.string().regex(/^\d+$/),
  symbol: z.string().min(1),
  name: z.string().min(1),
  tokenAddress: z.string().min(1),
  quote: z.object({
    currency: z.string().nullable(),
    bid: z.string().nullable(),
    ask: z.string().nullable(),
    dailyTradingVolume: z.string().nullable(),
    isTradingHalt: z.boolean().nullable(),
    generatedAt: z.iso.datetime().nullable(),
  }),
  currentMultiplier: z.string().nullable(),
  observedAt: z.iso.datetime(),
});
export type CachedRhjPriceSnapshot = z.infer<typeof cachedRhjPriceSnapshotSchema>;

/** Registry entry the route resolves before serving a snapshot (§6, §24). */
interface RhjStockTokenRegistryEntry {
  symbol: string;
  name: string;
  tokenAddress: string;
  currentMultiplier: string | null;
}

/** API contract for `GET /api/stocks/:symbol/prices` (§7, §27). */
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

interface RhjPriceSweepResult {
  skipped: boolean;
  reason?: string;
  durationMs: number;
  tokensSeen: number;
  quotesUpdated: number;
  individualFailures: number;
  /** Reference-health distribution across the sampled universe (§56). */
  referenceHealthy: number;
  referenceStale: number;
  referenceHalted: number;
  referenceUnavailable: number;
}

/**
 * Worker-maintained aggregate of every per-symbol RHJ snapshot (§42). Raw
 * snapshots only — derived values and freshness are computed when building
 * the API response.
 */
const cachedRhjPriceUniverseSchema = z.object({
  generatedAt: z.iso.datetime(),
  chainId: z.number().int(),
  registryRevision: cachedRhjPriceSnapshotSchema.shape.registryRevision,
  tokens: z.array(cachedRhjPriceSnapshotSchema),
});
type CachedRhjPriceUniverse = z.infer<typeof cachedRhjPriceUniverseSchema>;

/** API contract for `GET /api/stocks/prices` (§42). */
export interface StockTokenRhjPriceUniverseResponse {
  generatedAt: string;
  chainId: number;
  source: "robinhood_rhj_rest";
  semantics: "raw_underlying_equity_bid_ask";
  tokens: StockTokenRhjPriceResponse[];
}

// ---------------------------------------------------------------------------
// Reference health model (§6.2). A dedicated model for the RHJ reference
// pipeline — the retired oracle concepts (`feed_missing`, `oracle_paused`,
// `sequencer_down`, `sequencer_grace`, `off_hours`) do not exist here. There
// is no exchange-hours calendar: RHJ supplies a quote timestamp and explicit
// trading-halt state, so freshness is treated as freshness.
// ---------------------------------------------------------------------------

export const stockTokenReferenceHealthSchema = z.enum([
  "initializing",
  "healthy",
  "stale",
  "halted",
  "unavailable",
]);
export type StockTokenReferenceHealth = z.infer<typeof stockTokenReferenceHealthSchema>;

/**
 * The centrally derived Stock Token reference price (§6.3). One
 * implementation of the multiplication and health semantics, used by every
 * consumer. All arithmetic uses Decimal.
 */
interface StockTokenReferencePrice {
  health: StockTokenReferenceHealth;
  underlying: {
    bidUsd: string | null;
    askUsd: string | null;
    midUsd: string | null;
  };
  multiplier: string | null;
  tokenEquivalent: {
    bidUsd: string | null;
    askUsd: string | null;
    midUsd: string | null;
  };
  sourceGeneratedAt: string | null;
  observedAt: string | null;
  observedAgeSeconds: number | null;
  isTradingHalt: boolean | null;
}

/**
 * Build the Stock Token reference value from a cached RHJ snapshot (§6.3):
 *
 *   underlyingMidUsd   = (bid + ask) / 2        (Decimal)
 *   tokenEquivalentUsd = underlyingUsd × currentMultiplier
 *
 * Health classification:
 *  - no usable quote (bid/ask absent or invalid)      -> unavailable
 *  - multiplier absent/invalid/non-positive            -> unavailable
 *  - quote generated or observed 45+ seconds ago     -> stale
 *  - fresh quote + isTradingHalt === true              -> halted
 *  - fresh usable quote                                -> healthy
 *
 * `initializing` is not produced here — it is assigned at the aggregate
 * level when no RHJ universe exists at all (§22).
 */
export function buildStockTokenReferencePrice(
  snapshot: Pick<CachedRhjPriceSnapshot, "quote" | "currentMultiplier" | "observedAt">,
  now: Date = new Date(),
): StockTokenReferencePrice {
  const { bid, ask, currency } = snapshot.quote;
  const parsedBid = currency === "USD" ? positiveDecimal(bid) : null;
  const parsedAsk = currency === "USD" ? positiveDecimal(ask) : null;
  const usableQuote = parsedBid !== null || parsedAsk !== null;
  const mid = parsedBid !== null && parsedAsk !== null ? parsedBid.plus(parsedAsk).div(2) : null;
  const multiplier = positiveDecimal(snapshot.currentMultiplier);

  const freshness = getRhjQuoteFreshness(snapshot, now);
  const observedAgeSeconds = freshness.observedAgeSeconds;
  const isTradingHalt = snapshot.quote.isTradingHalt === true;

  let health: StockTokenReferenceHealth;
  if (!usableQuote || snapshot.quote.isTradingHalt === null) {
    health = "unavailable";
  } else if (multiplier === null) {
    health = "unavailable";
  } else if (freshness.status === "stale") {
    health = "stale";
  } else if (isTradingHalt) {
    health = "halted";
  } else {
    health = "healthy";
  }

  const mul = (value: ReturnType<typeof decimal> | null): string | null =>
    value !== null && multiplier !== null ? value.mul(multiplier).toFixed() : null;

  return {
    health,
    underlying: {
      bidUsd: parsedBid !== null ? parsedBid.toFixed() : null,
      askUsd: parsedAsk !== null ? parsedAsk.toFixed() : null,
      midUsd: mid !== null ? mid.toFixed() : null,
    },
    multiplier: multiplier !== null ? multiplier.toFixed() : null,
    tokenEquivalent: {
      bidUsd: parsedBid !== null ? mul(parsedBid) : null,
      askUsd: parsedAsk !== null ? mul(parsedAsk) : null,
      midUsd: mid !== null ? mul(mid) : null,
    },
    sourceGeneratedAt: snapshot.quote.generatedAt ?? null,
    observedAt: snapshot.observedAt,
    observedAgeSeconds,
    isTradingHalt: snapshot.quote.isTradingHalt ?? null,
  };
}

function positiveDecimal(value: string | null | undefined) {
  if (!value) return null;
  try {
    const parsed = decimal(value);
    return parsed.isFinite() && parsed.gt(0) ? parsed : null;
  } catch {
    return null;
  }
}

function skippedResult(reason: string): RhjPriceSweepResult {
  return {
    skipped: true,
    reason,
    durationMs: 0,
    tokensSeen: 0,
    quotesUpdated: 0,
    individualFailures: 0,
    referenceHealthy: 0,
    referenceStale: 0,
    referenceHalted: 0,
    referenceUnavailable: 0,
  };
}

// ---------------------------------------------------------------------------
// Freshness model (§23). Keep the timestamps separate: `generatedAt` is the
// RHJ source timestamp, `observedAt` is when Archer accepted the quote.
// A fresh transport observation cannot make an old source quote fresh again.
// ---------------------------------------------------------------------------

function getRhjQuoteFreshness(
  snapshot: Pick<CachedRhjPriceSnapshot, "observedAt" | "quote">,
  now: Date = new Date(),
): { status: RhjQuoteFreshness; observedAgeSeconds: number } {
  const observedMs = Date.parse(snapshot.observedAt);
  const observedAgeSeconds = Number.isFinite(observedMs)
    ? Math.max(0, Math.floor((now.getTime() - observedMs) / 1000))
    : Number.MAX_SAFE_INTEGER;
  const fresh = isRhjQuoteFresh(snapshot.quote.generatedAt, snapshot.observedAt, STOCK_TOKEN_RHJ_PRICE_FRESH_THRESHOLD_SECONDS * 1000, now.getTime());
  return {
    status: fresh ? "fresh" : "stale",
    observedAgeSeconds,
  };
}

/** Both the provider quote and our observation must be recent. */
export function isRhjQuoteFresh(generatedAt: string | null | undefined, observedAt: string, maxAgeMs: number, nowMs = Date.now()): boolean {
  if (!generatedAt) return false;
  const generatedMs = Date.parse(generatedAt);
  const observedMs = Date.parse(observedAt);
  return observedMs <= nowMs &&
    generatedMs <= observedMs + 1000 &&
    nowMs - observedMs < maxAgeMs &&
    nowMs - generatedMs < maxAgeMs;
}

/** Age of the RHJ source timestamp (`generatedAt`) at the observation time. */
function sourceAgeSeconds(generatedAt: string | null, observedAtIso: string): number | null {
  if (!generatedAt) return null;
  const generatedMs = Date.parse(generatedAt);
  const observedMs = Date.parse(observedAtIso);
  if (!Number.isFinite(generatedMs) || !Number.isFinite(observedMs)) return null;
  return Math.max(0, Math.floor((observedMs - generatedMs) / 1000));
}

// ---------------------------------------------------------------------------
// Distributed sweep lock (§15, §18). The lock is authoritative against
// overlapping execution across duplicate schedulers and replicas.
// ---------------------------------------------------------------------------

async function acquireRhjPriceSweepLock(chainId: number, ttlSeconds = 600): Promise<string | null> {
  // The sampler must wait for the connection on cold startup. The
  // fail-fast read connection is only for serving optional snapshots.
  const redis = getCacheRedis();
  const token = `${process.pid}-${crypto.randomUUID()}`;
  const result = await redis.set(stockTokenRhjPriceSweepLockKey(chainId), token, "EX", ttlSeconds, "NX");
  return result === "OK" ? token : null;
}

async function releaseRhjPriceSweepLock(chainId: number, token: string): Promise<void> {
  const redis = getCacheRedis();
  await redis.call("DELEX", stockTokenRhjPriceSweepLockKey(chainId), "IFEQ", token).catch(() => {
    log.warn({ chainId }, "RHJ price sweep lock release failed; the lease will expire");
  });
}

// ---------------------------------------------------------------------------
// Sweep metrics (§40). Lightweight Valkey counters mirroring the existing
// Stock Token CU metric pattern; no external metrics SDK is used.
// ---------------------------------------------------------------------------

interface RhjPriceMetricsInput {
  durationMs: number;
  tokensSeen: number;
  quotesUpdated: number;
  individualFailures: number;
  maxSnapshotAgeSeconds: number | null;
}

async function recordRhjPriceMetrics(input: RhjPriceMetricsInput): Promise<void> {
  const redis = getCacheRedis();
  const hour = Math.floor(Date.now() / 3_600_000);
  const seenKey = `${stockTokenRhjPriceMetricKey("tokens-seen")}:${hour}`;
  const updatedKey = `${stockTokenRhjPriceMetricKey("quotes-updated")}:${hour}`;
  const failuresKey = `${stockTokenRhjPriceMetricKey("individual-failures")}:${hour}`;
  const pipeline = redis.pipeline();
  pipeline.incrby(seenKey, input.tokensSeen);
  pipeline.incrby(updatedKey, input.quotesUpdated);
  pipeline.incrby(failuresKey, input.individualFailures);
  pipeline.expire(seenKey, 3_600 * 2);
  pipeline.expire(updatedKey, 3_600 * 2);
  pipeline.expire(failuresKey, 3_600 * 2);
  pipeline.set(`${stockTokenRhjPriceMetricKey("sweep-duration-ms")}:last`, String(input.durationMs), "EX", 86_400);
  if (input.maxSnapshotAgeSeconds !== null) {
    pipeline.set(
      `${stockTokenRhjPriceMetricKey("snapshot-age-seconds")}:last`,
      String(input.maxSnapshotAgeSeconds),
      "EX",
      86_400,
    );
  }
  await pipeline.exec().catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Snapshot cache (§13-§14)
// ---------------------------------------------------------------------------

/** Preserve the observation timestamp supplied by the provider adapter. */
function buildRhjPriceSnapshot(token: ActiveRhjStockToken, price: RhjStockTokenPrice, observedAt: string, registryRevision: string): CachedRhjPriceSnapshot {
  return {
    version: 2,
    registryRevision,
    symbol: token.symbol,
    name: token.name,
    tokenAddress: token.tokenAddress,
    quote: {
      currency: price.currency ?? null,
      bid: price.bid ?? null,
      ask: price.ask ?? null,
      dailyTradingVolume: price.dailyTradingVolume ?? null,
      isTradingHalt: price.isTradingHalt ?? null,
      generatedAt: price.generatedAt ?? null,
    },
    currentMultiplier: token.currentMultiplier,
    observedAt,
  };
}

function parseCachedQuote<T>(schema: z.ZodType<T>, raw: string | null): T | null {
  if (!raw) return null;
  try {
    return schema.safeParse(JSON.parse(raw)).data ?? null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

function matchesRhjSnapshot(
  snapshot: CachedRhjPriceSnapshot,
  token: Pick<ActiveRhjStockToken, "symbol" | "tokenAddress">,
  revision: string,
  now: number,
): boolean {
  const observedAt = Date.parse(snapshot.observedAt);
  return snapshot.registryRevision === revision &&
    snapshot.symbol === token.symbol &&
    snapshot.tokenAddress.toLowerCase() === token.tokenAddress.toLowerCase() &&
    observedAt <= now + 1000 &&
    now - observedAt < STOCK_TOKEN_RHJ_PRICE_CACHE_TTL_SECONDS * 1000;
}

/** Read the latest cached RHJ snapshot for the current symbol binding. */
export async function getCachedStockTokenRhjPrice(
  chainId: number,
  symbol: string,
): Promise<CachedRhjPriceSnapshot | null> {
  const redis = getReadCacheRedis();
  const revision = await readExternalRevision({ kind: "chain_registry", id: `chain:${chainId}` });
  const snapshot = parseCachedQuote(cachedRhjPriceSnapshotSchema, await redis.get(stockTokenRhjPriceCacheKey(chainId, symbol)).catch((error: unknown) => {
    log.warn({ error }, "RHJ quote snapshot cache unavailable");
    return null;
  }));
  if (!snapshot) return null;
  const token = await resolveRhjStockTokenBySymbol(chainId, symbol);
  if (!token || !matchesRhjSnapshot(snapshot, token, revision, Date.now()) ||
    revision !== await readExternalRevision({ kind: "chain_registry", id: `chain:${chainId}` })) return null;
  return snapshot;
}

// Publish both read surfaces together, and do not let a worker whose lease
// expired overwrite the snapshots published by its successor.
const PUBLISH_RHJ_SWEEP = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
for i = 2, #KEYS do
  local arg = (i - 2) * 2 + 2
  redis.call("SET", KEYS[i], ARGV[arg], "PXAT", ARGV[arg + 1])
end
return 1
`;

function isNewerRhjSnapshot(snapshot: CachedRhjPriceSnapshot, previous: CachedRhjPriceSnapshot): boolean {
  if (Date.parse(snapshot.observedAt) <= Date.parse(previous.observedAt)) return false;
  if (!previous.quote.generatedAt) return true;
  return snapshot.quote.generatedAt !== null &&
    Date.parse(snapshot.quote.generatedAt) >= Date.parse(previous.quote.generatedAt);
}

/**
 * Read the aggregate RHJ quote universe (Valkey only). Returns null when no
 * aggregate snapshot has been written or the cached payload fails schema
 * validation.
 */
export async function getCachedStockTokenRhjPriceUniverse(
  chainId: number,
): Promise<CachedRhjPriceUniverse | null> {
  const redis = getReadCacheRedis();
  const revision = await readExternalRevision({ kind: "chain_registry", id: `chain:${chainId}` });
  const universe = parseCachedQuote(cachedRhjPriceUniverseSchema, await redis.get(stockTokenRhjPriceUniverseCacheKey(chainId)).catch((error: unknown) => {
    log.warn({ error }, "RHJ quote universe cache unavailable");
    return null;
  }));
  if (!universe || universe.chainId !== chainId || universe.registryRevision !== revision) return null;
  const registry = new Map((await listActiveRhjStockTokens(chainId)).map(token => [token.tokenAddress.toLowerCase(), token]));
  const now = Date.now();
  universe.tokens = universe.tokens.filter(snapshot => {
    const token = registry.get(snapshot.tokenAddress.toLowerCase());
    return token && matchesRhjSnapshot(snapshot, token, revision, now);
  });
  if (revision !== await readExternalRevision({ kind: "chain_registry", id: `chain:${chainId}` })) return null;
  return universe;
}

// ---------------------------------------------------------------------------
// Response builder (§7, §9-§11, §23). Quote fields are the RHJ data passed
// through as decimal strings; everything under `derived` and
// `stockTokenEquivalent` is an Archer calculation using exact decimal
// arithmetic.
// ---------------------------------------------------------------------------

export function buildStockTokenRhjPriceResponse(
  token: RhjStockTokenRegistryEntry,
  snapshot: CachedRhjPriceSnapshot,
  now: Date = new Date(),
): StockTokenRhjPriceResponse {
  const bid = positiveDecimal(snapshot.quote.bid);
  const ask = positiveDecimal(snapshot.quote.ask);
  // Neither midpoint nor spread can be computed from a one-sided quote.
  const mid = bid !== null && ask !== null ? bid.plus(ask).div(2) : null;
  const spread = bid !== null && ask !== null ? ask.minus(bid) : null;
  const spreadBps = mid !== null && spread !== null && spread.gte(0) ? spread.div(mid).mul(10_000) : null;

  // §11 + §6.3: token-equivalent = RHJ quote x currentMultiplier via the
  // shared reference helper — one implementation of the multiplication.
  const reference = buildStockTokenReferencePrice(snapshot, now);
  const stockTokenEquivalent: StockTokenRhjPriceResponse["stockTokenEquivalent"] =
    reference.multiplier !== null
      ? {
          currentMultiplier: reference.multiplier,
          bidUsd: reference.tokenEquivalent.bidUsd,
          askUsd: reference.tokenEquivalent.askUsd,
          midUsd: reference.tokenEquivalent.midUsd,
          semantics: "derived_rhj_underlying_x_current_multiplier",
        }
      : null;

  return {
    // Identity comes from the authoritative registry entry resolved at
    // request time; the quote/multiplier/observedAt come from the snapshot.
    symbol: token.symbol,
    name: token.name,
    tokenAddress: token.tokenAddress,
    source: "robinhood_rhj_rest",
    semantics: "raw_underlying_equity_bid_ask",
    quote: { ...snapshot.quote },
    derived: {
      mid: mid !== null ? mid.toFixed() : null,
      spread: spread !== null ? spread.toFixed() : null,
      spreadBps: spreadBps !== null ? spreadBps.toDecimalPlaces(2).toFixed() : null,
    },
    stockTokenEquivalent,
    observedAt: snapshot.observedAt,
    freshness: getRhjQuoteFreshness(snapshot, now),
  };
}

/**
 * Build the whole-universe response (§42). Each entry is the same shape as
 * the single-symbol endpoint (derived values and freshness computed here, at
 * request time). The snapshot doubles as the registry identity: it carries the
 * canonical symbol/name/tokenAddress/currentMultiplier observed by the worker.
 */
export function buildStockTokenRhjPriceUniverseResponse(
  universe: CachedRhjPriceUniverse,
  now: Date = new Date(),
): StockTokenRhjPriceUniverseResponse {
  return {
    generatedAt: universe.generatedAt,
    chainId: universe.chainId,
    source: "robinhood_rhj_rest",
    semantics: "raw_underlying_equity_bid_ask",
    tokens: universe.tokens.map((snapshot) => buildStockTokenRhjPriceResponse(snapshot, snapshot, now)),
  };
}

// ---------------------------------------------------------------------------
// Live sampler (§15, §21-§22)
// ---------------------------------------------------------------------------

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

/**
 * Run one global RHJ price sweep. Safe to call from the queue processor or
 * the startup bootstrap; the Valkey lock guarantees a single sweep at a time.
 *
 * Failure behavior (§22): an individual symbol failure is logged and counted
 * but never wipes the previous snapshot — nothing is written for that symbol.
 * A quote with neither bid nor ask is likewise treated as a failed
 * observation so a null quote can never overwrite a last-known-good value.
 */
export async function sampleStockTokenRhjPrices(): Promise<RhjPriceSweepResult> {
  const chainId = STOCK_TOKEN_CHAIN_ID;
  const started = Date.now();
  const lockToken = await acquireRhjPriceSweepLock(chainId);
  if (!lockToken) {
    return skippedResult("sweep-already-running");
  }

  try {
    // The RHJ price universe (§16): active canonical `rhj` registry rows,
    // independent of oracle-feed status, Blockscout, Chainlink or sequencer
    // state — those concerns belong to the /chart pipeline.
    const registryRevision = await readExternalRevision({ kind: "chain_registry", id: `chain:${chainId}` });
    const tokens = await listActiveRhjStockTokens(chainId);
    let individualFailures = 0;
    let maxSnapshotAgeSeconds: number | null = null;
    const snapshotsBySymbol = new Map<string, CachedRhjPriceSnapshot>();
    const ambiguousSymbols = new Set<string>();
    const seenSymbols = new Set<string>();
    for (const { symbol } of tokens) {
      const key = symbol.toUpperCase();
      if (seenSymbols.has(key)) ambiguousSymbols.add(key);
      seenSymbols.add(key);
    }
    const sampleTokens = tokens.filter(token => !ambiguousSymbols.has(token.symbol.toUpperCase()));
    individualFailures += tokens.length - sampleTokens.length;

    await mapWithConcurrency(sampleTokens, RHJ_PRICE_SWEEP_CONCURRENCY, async (token) => {
      try {
        const { observation } = await rhjClient.getPriceObservation(token.symbol, {
          mode: "sample", deployment: { chainId, tokenAddress: token.tokenAddress },
        });
        const price = observation.payload;
        if (!positiveDecimal(price.bid) && !positiveDecimal(price.ask)) {
          // Never replace a usable cached quote with empty/non-price values.
          individualFailures += 1;
          log.warn({ symbol: token.symbol }, "RHJ returned no usable bid or ask; keeping previous snapshot");
          return;
        }
        const snapshot = buildRhjPriceSnapshot(token, price, observation.originObservedAt, registryRevision);
        if (snapshot.quote.generatedAt && Date.parse(snapshot.quote.generatedAt) > Date.parse(snapshot.observedAt) + 1000) {
          individualFailures += 1;
          log.warn({ symbol: token.symbol }, "RHJ quote timestamp is ahead of its observation; keeping previous snapshot");
          return;
        }
        snapshotsBySymbol.set(token.symbol, snapshot);
      } catch (error) {
        individualFailures += 1;
        log.warn(
          { symbol: token.symbol, error: error instanceof Error ? error.message : String(error) },
          "RHJ Stock Token quote fetch failed",
        );
      }
    });

    const redis = getCacheRedis();
    const keys = sampleTokens.map(token => stockTokenRhjPriceCacheKey(chainId, token.symbol));
    const previousValues = keys.length ? await redis.mget(keys) : [];
    const now = Date.now();
    const universe: CachedRhjPriceUniverse = {
      chainId, registryRevision, generatedAt: new Date(now).toISOString(), tokens: [],
    };
    const changedKeys: string[] = [];
    const changedValues: Array<string | number> = [];
    for (const [index, token] of sampleTokens.entries()) {
      const previous = parseCachedQuote(cachedRhjPriceSnapshotSchema, previousValues[index] ?? null);
      const retained = previous && matchesRhjSnapshot(previous, token, registryRevision, now) ? previous : null;
      const snapshot = snapshotsBySymbol.get(token.symbol);
      if (snapshot && matchesRhjSnapshot(snapshot, token, registryRevision, now) &&
        (!retained || isNewerRhjSnapshot(snapshot, retained))) {
        changedKeys.push(keys[index]!);
        changedValues.push(JSON.stringify(snapshot), Date.parse(snapshot.observedAt) + STOCK_TOKEN_RHJ_PRICE_CACHE_TTL_SECONDS * 1000);
        universe.tokens.push(snapshot);
        const sourceAge = sourceAgeSeconds(snapshot.quote.generatedAt, snapshot.observedAt);
        if (sourceAge !== null) maxSnapshotAgeSeconds = Math.max(maxSnapshotAgeSeconds ?? -1, sourceAge);
      } else {
        if (snapshot) individualFailures += 1;
        if (retained) universe.tokens.push(retained);
      }
    }
    if (registryRevision !== await readExternalRevision({ kind: "chain_registry", id: `chain:${chainId}` })) return skippedResult("registry-changed");
    const committed = await redis.eval(
      PUBLISH_RHJ_SWEEP, changedKeys.length + 2,
      stockTokenRhjPriceSweepLockKey(chainId), ...changedKeys, stockTokenRhjPriceUniverseCacheKey(chainId),
      lockToken, ...changedValues, JSON.stringify(universe), now + STOCK_TOKEN_RHJ_PRICE_UNIVERSE_CACHE_TTL_SECONDS * 1000,
    );
    if (committed !== 1) return skippedResult("sweep-lease-lost");
    const quotesUpdated = changedKeys.length;

    const result: RhjPriceSweepResult = {
      skipped: false,
      durationMs: Date.now() - started,
      tokensSeen: tokens.length,
      quotesUpdated,
      individualFailures,
      referenceHealthy: 0,
      referenceStale: 0,
      referenceHalted: 0,
      referenceUnavailable: 0,
    };
    for (const snapshot of universe.tokens) {
      switch (buildStockTokenReferencePrice(snapshot).health) {
        case "healthy":
          result.referenceHealthy += 1;
          break;
        case "stale":
          result.referenceStale += 1;
          break;
        case "halted":
          result.referenceHalted += 1;
          break;
        default:
          result.referenceUnavailable += 1;
          break;
      }
    }
    await recordRhjPriceMetrics({ ...result, maxSnapshotAgeSeconds });

    log.info(
      {
        component: "stock-token-rhj-prices",
        durationMs: result.durationMs,
        tokensSeen: result.tokensSeen,
        quotesUpdated: result.quotesUpdated,
        individualFailures: result.individualFailures,
        universeTokens: universe.tokens.length,
        maxSnapshotAgeSeconds,
        referenceHealthy: result.referenceHealthy,
        referenceStale: result.referenceStale,
        referenceHalted: result.referenceHalted,
        referenceUnavailable: result.referenceUnavailable,
      },
      "stock token RHJ price sweep complete",
    );
    return result;
  } finally {
    await releaseRhjPriceSweepLock(chainId, lockToken);
  }
}
