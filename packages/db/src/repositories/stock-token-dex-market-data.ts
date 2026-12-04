/**
 * DEX Screener Stock Token market persistence (§14, §58). PostgreSQL is the
 * durable source of truth for the selected-pair DEX market surface; Valkey
 * only accelerates reads. SQL/data-layer behavior lives here — never in the
 * worker processor or the UI. The worker writes; the BFF reads.
 *
 * `pair_id` is an opaque provider identifier (text) — never an EVM address.
 * Provider/API calls are strictly out of scope for this module.
 */
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "../client.js";
import * as schema from "../schema/index.js";
import type { Transaction } from "../transactions.js";

const DEX_PROVIDER = "dexscreener";
const DEX_PROVIDER_CHAIN_ID = "robinhood";

export type DexMarketStateStatus = "initializing" | "active" | "stale" | "no_pair" | "unavailable";
type DexCandleInterval = "1m" | "5m" | "1h" | "1d";

// ---------------------------------------------------------------------------
// Candidate pair persistence (§14.1)
// ---------------------------------------------------------------------------

export interface DexPairCandidateInput {
  pairId: string;
  dexId: string | null;
  pairUrl: string | null;
  baseTokenAddress: string;
  quoteTokenAddress: string;
  labels: string[] | null;
  pairCreatedAt: Date | null;
  lastPriceUsd: string | null;
  lastLiquidityUsd: string | null;
  lastVolume24hUsd: string | null;
  lastPriceChange24hPct: string | null;
  lastTxns24h: { buys: number | null; sells: number | null } | null;
}

export interface DexPairCandidateRow extends DexPairCandidateInput {
  id: string;
  chainId: number;
  tokenAddress: string;
  provider: string;
  providerChainId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Upsert chartable candidate pools for one Stock Token. The registry may
 * contain non-USDG quote pairs for provider-chart selection; canonical USDG
 * execution selection is maintained separately in `stock_token_dex_market_state`.
 * Existing rows keep their identity and `last_seen_at` advances on discovery.
 */
export async function upsertDexPairCandidates(
  chainId: number,
  tokenAddress: string,
  candidates: DexPairCandidateInput[],
  seenAt: Date,
  tx?: Transaction,
): Promise<void> {
  if (candidates.length === 0) return;
  const table = schema.stockTokenDexPair;
  const excluded = (column: string) => sql.raw(`excluded.${column}`);
  const executor = tx ?? db;
  await executor
    .insert(table)
    .values(
      candidates.map((candidate) => ({
        chainId,
        tokenAddress,
        provider: DEX_PROVIDER,
        providerChainId: DEX_PROVIDER_CHAIN_ID,
        pairId: candidate.pairId,
        dexId: candidate.dexId,
        pairUrl: candidate.pairUrl,
        baseTokenAddress: candidate.baseTokenAddress,
        quoteTokenAddress: candidate.quoteTokenAddress,
        labels: candidate.labels,
        pairCreatedAt: candidate.pairCreatedAt,
        lastPriceUsd: candidate.lastPriceUsd,
        lastLiquidityUsd: candidate.lastLiquidityUsd,
        lastVolume24hUsd: candidate.lastVolume24hUsd,
        lastPriceChange24hPct: candidate.lastPriceChange24hPct,
        lastTxns24h: candidate.lastTxns24h,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
      })),
    )
    .onConflictDoUpdate({
      target: [table.chainId, table.tokenAddress, table.provider, table.pairId],
      set: {
        dexId: excluded("dex_id"),
        pairUrl: excluded("pair_url"),
        baseTokenAddress: excluded("base_token_address"),
        quoteTokenAddress: excluded("quote_token_address"),
        labels: excluded("labels"),
        pairCreatedAt: excluded("pair_created_at"),
        lastPriceUsd: excluded("last_price_usd"),
        lastLiquidityUsd: excluded("last_liquidity_usd"),
        lastVolume24hUsd: excluded("last_volume_24h_usd"),
        lastPriceChange24hPct: excluded("last_price_change_24h_pct"),
        lastTxns24h: excluded("last_txns_24h"),
        lastSeenAt: seenAt,
        updatedAt: new Date(),
      },
      setWhere: sql`${excluded("last_seen_at")} > ${table.lastSeenAt}`,
    });
}

/** Every persisted candidate pool for one Stock Token (discovery registry). */
export async function getDexPairCandidates(chainId: number, tokenAddress: string): Promise<DexPairCandidateRow[]> {
  const table = schema.stockTokenDexPair;
  const rows = await db
    .select()
    .from(table)
    .where(and(eq(table.chainId, chainId), eq(table.provider, DEX_PROVIDER), eq(table.providerChainId, DEX_PROVIDER_CHAIN_ID),
      eq(sql<string>`lower(${table.tokenAddress})`, tokenAddress.toLowerCase())));
  return rows.map((row) => normalizePairRow(row));
}

/** Candidate pools for many Stock Tokens, keyed by lowercased token address. */
export async function getDexPairCandidatesByTokens(
  chainId: number,
  tokenAddresses: string[],
): Promise<Map<string, DexPairCandidateRow[]>> {
  if (tokenAddresses.length === 0) return new Map();
  const table = schema.stockTokenDexPair;
  const normalizedAddresses = tokenAddresses.map((address) => address.toLowerCase());
  const rows = await db
    .select()
    .from(table)
    .where(and(eq(table.chainId, chainId), eq(table.provider, DEX_PROVIDER), eq(table.providerChainId, DEX_PROVIDER_CHAIN_ID),
      inArray(sql<string>`lower(${table.tokenAddress})`, normalizedAddresses)));
  const byToken = new Map<string, DexPairCandidateRow[]>();
  for (const row of rows) {
    const key = row.tokenAddress.toLowerCase();
    const list = byToken.get(key) ?? [];
    list.push(normalizePairRow(row));
    byToken.set(key, list);
  }
  return byToken;
}

function normalizePairRow(row: typeof schema.stockTokenDexPair.$inferSelect): DexPairCandidateRow {
  const numeric = (value: string | null): string | null => value;
  return {
    id: row.id,
    chainId: row.chainId,
    tokenAddress: row.tokenAddress,
    provider: row.provider,
    providerChainId: row.providerChainId,
    pairId: row.pairId,
    dexId: row.dexId,
    pairUrl: row.pairUrl,
    baseTokenAddress: row.baseTokenAddress,
    quoteTokenAddress: row.quoteTokenAddress,
    labels: row.labels ?? null,
    pairCreatedAt: row.pairCreatedAt,
    lastPriceUsd: numeric(row.lastPriceUsd),
    lastLiquidityUsd: numeric(row.lastLiquidityUsd),
    lastVolume24hUsd: numeric(row.lastVolume24hUsd),
    lastPriceChange24hPct: numeric(row.lastPriceChange24hPct),
    lastTxns24h: row.lastTxns24h ?? null,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Selected-pair market state (§14.2)
// ---------------------------------------------------------------------------

export interface DexMarketStateRow {
  id: string;
  chainId: number;
  tokenAddress: string;
  symbol: string | null;
  selectedPairId: string | null;
  selectedDexId: string | null;
  selectionVersion: number;
  selectionReason: string | null;
  selectedAt: Date | null;
  lastPairSwitchAt: Date | null;
  lastObservedAt: Date | null;
  lastSuccessAt: Date | null;
  status: DexMarketStateStatus;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

interface SelectedDexPairUpsert {
  symbol?: string | null;
  selectedPairId: string | null;
  selectedDexId: string | null;
  selectionVersion: number;
  selectionReason: string | null;
  selectedAt: Date | null;
  lastPairSwitchAt?: Date | null;
  status: DexMarketStateStatus;
  lastObservedAt: Date;
  lastSuccessAt?: Date | null;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  metadata?: Record<string, unknown>;
}

/** Read a selection, locking its row when making a discovery decision. */
export async function getSelectedDexPair(chainId: number, tokenAddress: string, tx?: Transaction): Promise<DexMarketStateRow | null> {
  const table = schema.stockTokenDexMarketState;
  const query = (tx ?? db)
    .select()
    .from(table)
    .where(and(eq(table.chainId, chainId), tx
      ? eq(table.tokenAddress, tokenAddress)
      : eq(sql<string>`lower(${table.tokenAddress})`, tokenAddress.toLowerCase())))
    .limit(1);
  const [row] = await (tx ? query.for("update") : query);
  return row ? normalizeStateRow(row) : null;
}

/** Every persisted DEX market-state row for a chain (used by the overview). */
export async function listDexMarketStates(chainId: number): Promise<DexMarketStateRow[]> {
  const table = schema.stockTokenDexMarketState;
  const rows = await db.select().from(table).where(eq(table.chainId, chainId));
  return rows.map(normalizeStateRow);
}

function normalizeStateRow(row: typeof schema.stockTokenDexMarketState.$inferSelect): DexMarketStateRow {
  return {
    id: row.id,
    chainId: row.chainId,
    tokenAddress: row.tokenAddress,
    symbol: row.symbol,
    selectedPairId: row.selectedPairId,
    selectedDexId: row.selectedDexId,
    selectionVersion: row.selectionVersion,
    selectionReason: row.selectionReason,
    selectedAt: row.selectedAt,
    lastPairSwitchAt: row.lastPairSwitchAt,
    lastObservedAt: row.lastObservedAt,
    lastSuccessAt: row.lastSuccessAt,
    status: (row.status ?? "initializing") as DexMarketStateStatus,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Persist a selection, returning false when newer state has already won. */
export async function upsertSelectedDexPair(
  chainId: number,
  tokenAddress: string,
  update: SelectedDexPairUpsert,
  tx?: Transaction,
): Promise<boolean> {
  const table = schema.stockTokenDexMarketState;
  const executor = tx ?? db;
  const now = new Date();
  const [accepted] = await executor
    .insert(table)
    .values({
      chainId,
      tokenAddress,
      symbol: update.symbol ?? null,
      selectedPairId: update.selectedPairId,
      selectedDexId: update.selectedDexId,
      selectionVersion: update.selectionVersion,
      selectionReason: update.selectionReason,
      selectedAt: update.selectedAt,
      lastPairSwitchAt: update.lastPairSwitchAt ?? null,
      lastObservedAt: update.lastObservedAt,
      lastSuccessAt: update.lastSuccessAt ?? null,
      status: update.status,
      lastErrorCode: update.lastErrorCode ?? null,
      lastErrorMessage: update.lastErrorMessage ?? null,
      metadata: update.metadata ?? {},
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [table.chainId, table.tokenAddress],
      set: {
        symbol: sql`coalesce(${sql.raw("excluded.symbol")}, ${table.symbol})`,
        selectedPairId: sql.raw("excluded.selected_pair_id"),
        selectedDexId: sql.raw("excluded.selected_dex_id"),
        selectionVersion: sql.raw("excluded.selection_version"),
        selectionReason: sql.raw("excluded.selection_reason"),
        selectedAt: sql.raw("excluded.selected_at"),
        lastPairSwitchAt: sql`coalesce(excluded.last_pair_switch_at, ${table.lastPairSwitchAt})`,
        lastObservedAt: sql.raw("excluded.last_observed_at"),
        lastSuccessAt: sql.raw("excluded.last_success_at"),
        status: sql.raw("excluded.status"),
        lastErrorCode: sql.raw("excluded.last_error_code"),
        lastErrorMessage: sql.raw("excluded.last_error_message"),
        metadata: sql.raw("excluded.metadata"),
        updatedAt: now,
      },
      setWhere: sql`excluded.last_observed_at > coalesce(${table.lastObservedAt}, '-infinity')
        and ((excluded.selection_version = ${table.selectionVersion}
          and excluded.selected_pair_id is not distinct from ${table.selectedPairId})
          or (excluded.selection_version = ${table.selectionVersion} + 1
            and excluded.selected_pair_id is distinct from ${table.selectedPairId}))`,
    })
    .returning({ id: table.id });
  return accepted !== undefined;
}

export interface DexMarketStateUpsertRow extends SelectedDexPairUpsert {
  chainId: number;
  tokenAddress: string;
}

/**
 * Refresh sampled market state without overwriting a concurrent discovery
 * decision. Returned addresses still had the sampled selection at write time.
 */
export async function upsertDexMarketStates(rows: DexMarketStateUpsertRow[], tx?: Transaction): Promise<Array<{ tokenAddress: string }>> {
  if (rows.length === 0) return [];
  const table = schema.stockTokenDexMarketState;
  const executor = tx ?? db;
  const now = new Date();
  return executor
    .insert(table)
    .values(
      rows.map(({ chainId, tokenAddress, ...update }) => ({
        chainId,
        tokenAddress,
        symbol: update.symbol ?? null,
        selectedPairId: update.selectedPairId,
        selectedDexId: update.selectedDexId,
        selectionVersion: update.selectionVersion,
        selectionReason: update.selectionReason,
        selectedAt: update.selectedAt,
        lastPairSwitchAt: update.lastPairSwitchAt ?? null,
        lastObservedAt: update.lastObservedAt,
        lastSuccessAt: update.lastSuccessAt ?? null,
        status: update.status,
        lastErrorCode: update.lastErrorCode ?? null,
        lastErrorMessage: update.lastErrorMessage ?? null,
        metadata: update.metadata ?? {},
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [table.chainId, table.tokenAddress],
      set: {
        symbol: sql`coalesce(${sql.raw("excluded.symbol")}, ${table.symbol})`,
        lastObservedAt: sql.raw("excluded.last_observed_at"),
        lastSuccessAt: sql.raw("excluded.last_success_at"),
        status: sql.raw("excluded.status"),
        lastErrorCode: sql.raw("excluded.last_error_code"),
        lastErrorMessage: sql.raw("excluded.last_error_message"),
        updatedAt: now,
      },
      setWhere: sql`excluded.selection_version = ${table.selectionVersion}
        and excluded.selected_pair_id = ${table.selectedPairId}
        and excluded.last_observed_at > coalesce(${table.lastObservedAt}, '-infinity')`,
    })
    .returning({ tokenAddress: table.tokenAddress });
}

/** Record a failed discovery attempt without changing the current selection or last success. */
export async function markDexPairDiscoveryFailure(
  chainId: number,
  tokenAddress: string,
  symbol: string,
  errorMessage: string,
  attemptedAt: Date,
): Promise<void> {
  const table = schema.stockTokenDexMarketState;
  const errorCode = "discovery-failed";
  await db.insert(table).values({
    chainId, tokenAddress, symbol, status: "unavailable", lastObservedAt: attemptedAt,
    lastErrorCode: errorCode, lastErrorMessage: errorMessage,
  }).onConflictDoUpdate({
    target: [table.chainId, table.tokenAddress],
    set: {
      status: sql`case when ${table.selectedPairId} is null then 'unavailable' else 'stale' end`,
      lastObservedAt: attemptedAt,
      lastErrorCode: errorCode,
      lastErrorMessage: errorMessage,
      updatedAt: new Date(),
    },
    setWhere: sql`excluded.last_observed_at > coalesce(${table.lastObservedAt}, '-infinity')`,
  });
}

export interface DexPairCurrentStateUpsert {
  chainId: number;
  tokenAddress: string;
  pairId: string;
  dexId: string | null;
  baseTokenAddress: string;
  quoteTokenAddress: string;
  pairCreatedAt: Date | null;
  priceUsd: string | null;
  liquidityUsd: string | null;
  volume24hUsd: string | null;
  priceChange24hPct: string | null;
  txns24h: { buys: number | null; sells: number | null } | null;
  seenAt: Date;
}

/**
 * Batched current-state refresh for the selected pairs sampled in one sweep
 * (§17). One multi-row upsert instead of one UPDATE per token. The conflict
 * target is the candidate-pair unique scope; the insert branch carries the
 * identity of the pair as well as the sampled metrics.
 */
export async function upsertDexPairCurrentStates(rows: DexPairCurrentStateUpsert[], tx?: Transaction): Promise<void> {
  if (rows.length === 0) return;
  const table = schema.stockTokenDexPair;
  const excluded = (column: string) => sql.raw(`excluded.${column}`);
  const executor = tx ?? db;
  const now = new Date();
  await executor
    .insert(table)
    .values(
      rows.map((row) => ({
        chainId: row.chainId,
        tokenAddress: row.tokenAddress,
        provider: DEX_PROVIDER,
        providerChainId: DEX_PROVIDER_CHAIN_ID,
        pairId: row.pairId,
        dexId: row.dexId,
        baseTokenAddress: row.baseTokenAddress,
        quoteTokenAddress: row.quoteTokenAddress,
        pairCreatedAt: row.pairCreatedAt,
        lastPriceUsd: row.priceUsd,
        lastLiquidityUsd: row.liquidityUsd,
        lastVolume24hUsd: row.volume24hUsd,
        lastPriceChange24hPct: row.priceChange24hPct,
        lastTxns24h: row.txns24h,
        firstSeenAt: row.seenAt,
        lastSeenAt: row.seenAt,
        metadata: {},
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [table.chainId, table.tokenAddress, table.provider, table.pairId],
      set: {
        lastPriceUsd: excluded("last_price_usd"),
        lastLiquidityUsd: excluded("last_liquidity_usd"),
        lastVolume24hUsd: excluded("last_volume_24h_usd"),
        lastPriceChange24hPct: excluded("last_price_change_24h_pct"),
        lastTxns24h: excluded("last_txns_24h"),
        lastSeenAt: excluded("last_seen_at"),
        updatedAt: now,
      },
      setWhere: sql`${excluded("last_seen_at")} > ${table.lastSeenAt}`,
    });
}

// ---------------------------------------------------------------------------
// Locally sampled candles (§14.3, §15)
// ---------------------------------------------------------------------------

export interface DexCandleUpsert {
  chainId: number;
  tokenAddress: string;
  pairId: string;
  interval: DexCandleInterval;
  bucketStart: Date;
  priceUsd: string;
  observedAt: Date;
}

export function dexBucketStartFor(observedAt: Date, intervalSeconds: number): Date {
  const epoch = Math.floor(observedAt.getTime() / 1000);
  const bucket = epoch - (epoch % intervalSeconds);
  return new Date(bucket * 1000);
}

export const DEX_CANDLE_INTERVALS: ReadonlyArray<{ interval: DexCandleInterval; seconds: number }> = [
  { interval: "1m", seconds: 60 },
  { interval: "5m", seconds: 300 },
  { interval: "1h", seconds: 3_600 },
  { interval: "1d", seconds: 86_400 },
];

/**
 * Merge each sampled price into its buckets in observation order. A late
 * observation can change open or the extrema, but cannot replace close.
 * A repeated bucket endpoint timestamp does not count as a second sample.
 */
export async function upsertDexPriceCandles(candles: DexCandleUpsert[], tx?: Transaction): Promise<Array<{ interval: string }>> {
  if (candles.length === 0) return [];
  const table = schema.stockTokenDexPriceCandle;
  const excluded = (column: string) => sql.raw(`excluded.${column}`);
  const executor = tx ?? db;
  return executor
    .insert(table)
    .values(
      candles.map((candle) => ({
        chainId: candle.chainId,
        tokenAddress: candle.tokenAddress,
        pairId: candle.pairId,
        interval: candle.interval,
        bucketStart: candle.bucketStart,
        open: candle.priceUsd,
        high: candle.priceUsd,
        low: candle.priceUsd,
        close: candle.priceUsd,
        sampleCount: 1,
        firstObservedAt: candle.observedAt,
        lastObservedAt: candle.observedAt,
      })),
    )
    .onConflictDoUpdate({
      target: [table.chainId, table.tokenAddress, table.pairId, table.interval, table.bucketStart],
      set: {
        open: sql`case when ${excluded("first_observed_at")} < ${table.firstObservedAt} then ${excluded("open")} else ${table.open} end`,
        high: sql`greatest(${table.high}, ${excluded("high")})`,
        low: sql`least(${table.low}, ${excluded("low")})`,
        close: sql`case when ${excluded("last_observed_at")} > ${table.lastObservedAt} then ${excluded("close")} else ${table.close} end`,
        sampleCount: sql`${table.sampleCount} + 1`,
        firstObservedAt: sql`least(${table.firstObservedAt}, ${excluded("first_observed_at")})`,
        lastObservedAt: sql`greatest(${table.lastObservedAt}, ${excluded("last_observed_at")})`,
        updatedAt: new Date(),
      },
      setWhere: sql`${excluded("last_observed_at")} not in (${table.firstObservedAt}, ${table.lastObservedAt})`,
    })
    .returning({ interval: table.interval });
}

interface DexSparklinePoint {
  bucketStart: Date;
  close: string;
}

interface DexPairRef {
  tokenAddress: string;
  pairId: string;
}

interface DexSparklineBatchRow extends DexSparklinePoint {
  tokenAddress: string;
  pairId: string;
}

/**
 * Batch sparkline closes for many selected pairs (§31). One parameterized
 * query: `jsonb_to_recordset` carries the (token, pair) refs and a lateral
 * join picks the most recent `limitPerPair` buckets and the outer query
 * explicitly orders each series by ascending time.
 * Callers group by `tokenAddress:pairId`.
 */
export async function getDexSparklinesForPairs(
  chainId: number,
  pairs: DexPairRef[],
  interval: DexCandleInterval,
  since: Date,
  now: Date,
  limitPerPair: number,
): Promise<DexSparklineBatchRow[]> {
  if (pairs.length === 0) return [];
  const table = schema.stockTokenDexPriceCandle;
  const pairRefsJson = JSON.stringify(
    pairs.map((pair) => ({ token_address: pair.tokenAddress, pair_id: pair.pairId })),
  );
  const rows = await db.execute(sql`
    SELECT t.token_address, t.pair_id, t.bucket_start, t.close
    FROM jsonb_to_recordset(${pairRefsJson}::jsonb) AS refs(token_address text, pair_id text)
    CROSS JOIN LATERAL (
      SELECT ${table.tokenAddress} AS token_address, ${table.pairId} AS pair_id,
             ${table.bucketStart} AS bucket_start, ${table.close} AS close
      FROM ${table}
      WHERE ${table.chainId} = ${chainId}
        AND ${table.interval} = ${interval}
        AND ${table.tokenAddress} = refs.token_address
        AND ${table.pairId} = refs.pair_id
        AND ${table.bucketStart} >= ${since}
        AND ${table.bucketStart} <= ${now}
        AND ${table.lastObservedAt} <= ${now}
      ORDER BY ${table.bucketStart} DESC
      LIMIT ${limitPerPair}
    ) t
    ORDER BY t.token_address, t.pair_id, t.bucket_start
  `);

  const result: DexSparklineBatchRow[] = [];
  for (const row of rows.rows as Array<{
    token_address: string;
    pair_id: string;
    bucket_start: string;
    close: string;
  }>) {
    // `db.execute()` returns raw driver values and does not apply Drizzle's
    // schema decoders. In particular, node-postgres is configured by Drizzle
    // to return timestamptz values as strings. Reapply the declared column
    // mapper here so this repository keeps its `Date` return contract. The
    // table instance types `mapFromDriverValue` as the base column method
    // returning `unknown`, so the concrete `Date` result is asserted.
    const bucketStart = table.bucketStart.mapFromDriverValue(row.bucket_start) as Date | null;
    if (!bucketStart || Number.isNaN(bucketStart.getTime())) {
      throw new Error("Stock Token DEX sparkline query returned an invalid bucket timestamp");
    }
    result.push({ tokenAddress: row.token_address, pairId: row.pair_id, bucketStart, close: row.close });
  }
  return result;
}

/**
 * Batch 7-day change inputs for many selected pairs (§31). Both closes must
 * be within one sampling bucket of their respective endpoints and come from
 * the same snapshot. A gap in the pair's history is not a 7-day change.
 */
export async function getDexChange7dForPairs(
  chainId: number,
  pairs: DexPairRef[],
  interval: DexCandleInterval,
  now: Date,
): Promise<Map<string, DexChange7dResult>> {
  const results = new Map<string, DexChange7dResult>();
  if (pairs.length === 0) return results;
  const table = schema.stockTokenDexPriceCandle;
  const cutoff = new Date(now.getTime() - 7 * 86_400_000);
  const { seconds } = DEX_CANDLE_INTERVALS.find(value => value.interval === interval)!;
  const latestFrom = new Date(now.getTime() - seconds * 1000);
  const priorFrom = new Date(cutoff.getTime() - seconds * 1000);
  const pairRefsJson = JSON.stringify(
    pairs.map((pair) => ({ token_address: pair.tokenAddress, pair_id: pair.pairId })),
  );

  const rows = await db.execute<{ token_address: string; pair_id: string; latest_close: string; prior_close: string }>(sql`
    SELECT refs.token_address, refs.pair_id, latest.close AS latest_close, prior.close AS prior_close
    FROM jsonb_to_recordset(${pairRefsJson}::jsonb) AS refs(token_address text, pair_id text)
    CROSS JOIN LATERAL (
      SELECT ${table.close} AS close
      FROM ${table}
      WHERE ${table.chainId} = ${chainId}
        AND ${table.interval} = ${interval}
        AND ${table.tokenAddress} = refs.token_address
        AND ${table.pairId} = refs.pair_id
        AND ${table.bucketStart} >= ${dexBucketStartFor(latestFrom, seconds)}
        AND ${table.bucketStart} <= ${now}
        AND ${table.lastObservedAt} >= ${latestFrom}
        AND ${table.lastObservedAt} <= ${now}
      ORDER BY ${table.bucketStart} DESC
      LIMIT 1
    ) latest
    CROSS JOIN LATERAL (
      SELECT ${table.close} AS close
      FROM ${table}
      WHERE ${table.chainId} = ${chainId}
        AND ${table.interval} = ${interval}
        AND ${table.tokenAddress} = refs.token_address
        AND ${table.pairId} = refs.pair_id
        AND ${table.bucketStart} >= ${dexBucketStartFor(priorFrom, seconds)}
        AND ${table.bucketStart} <= ${cutoff}
        AND ${table.lastObservedAt} >= ${priorFrom}
        AND ${table.lastObservedAt} <= ${cutoff}
      ORDER BY ${table.bucketStart} DESC
      LIMIT 1
    ) prior
  `);

  for (const row of rows.rows) {
    results.set(`${row.token_address.toLowerCase()}:${row.pair_id}`, { latestClose: row.latest_close, priorClose: row.prior_close });
  }
  return results;
}

export interface DexChange7dResult {
  latestClose: string;
  priorClose: string;
}

export interface DexChartCandleRow {
  pairId: string;
  bucketStart: Date;
  open: string;
  high: string;
  low: string;
  close: string;
  sampleCount: number;
  firstObservedAt: Date;
  lastObservedAt: Date;
}

/** Selected-pair local fallback bars for one interval window (§29-§30). */
export async function getDexChartFallback(
  chainId: number,
  tokenAddress: string,
  pairId: string,
  interval: DexCandleInterval,
  from: Date,
  to: Date,
  limit: number,
): Promise<DexChartCandleRow[]> {
  const table = schema.stockTokenDexPriceCandle;
  // Always bound from the newest side of the requested window. An ascending
  // LIMIT silently drops the most recent 1m observations once a 24h window
  // exceeds the route's row cap, making an apparently live chart stale. Query
  // newest-first for the cap, then restore chronological order for chart APIs.
  const rows = await db
    .select({
      pairId: table.pairId,
      bucketStart: table.bucketStart,
      open: table.open,
      high: table.high,
      low: table.low,
      close: table.close,
      sampleCount: table.sampleCount,
      firstObservedAt: table.firstObservedAt,
      lastObservedAt: table.lastObservedAt,
    })
    .from(table)
    .where(
      and(
        eq(table.chainId, chainId),
        eq(table.tokenAddress, tokenAddress),
        eq(table.pairId, pairId),
        eq(table.interval, interval),
        gte(table.bucketStart, from),
        lte(table.bucketStart, to),
      ),
    )
    .orderBy(desc(table.bucketStart))
    .limit(limit);
  return rows.reverse();
}

/**
 * Terminal history across every pair that was actually selected for a token
 * during the requested window. Rows remain pair-labelled so callers can draw
 * discontinuous pool segments without ever synthesizing one price series
 * across a pair switch. Candles only exist for a pair while the worker had it
 * selected, so this does not pull arbitrary candidate-pool history.
 */
export async function getDexChartHistory(
  chainId: number,
  tokenAddress: string,
  interval: DexCandleInterval,
  from: Date,
  to: Date,
  limit: number,
  before?: { bucketStart: Date; pairId: string },
): Promise<DexChartCandleRow[]> {
  const table = schema.stockTokenDexPriceCandle;
  const rows = await db
    .select({
      pairId: table.pairId,
      bucketStart: table.bucketStart,
      open: table.open,
      high: table.high,
      low: table.low,
      close: table.close,
      sampleCount: table.sampleCount,
      firstObservedAt: table.firstObservedAt,
      lastObservedAt: table.lastObservedAt,
    })
    .from(table)
    .where(
      and(
        eq(table.chainId, chainId),
        eq(table.tokenAddress, tokenAddress),
        eq(table.interval, interval),
        gte(table.bucketStart, from),
        lte(table.bucketStart, to),
        before ? sql`(${table.bucketStart}, ${table.pairId}) < (${before.bucketStart}, ${before.pairId})` : undefined,
      ),
    )
    .orderBy(desc(table.bucketStart), desc(table.pairId))
    .limit(limit);
  return rows.reverse();
}

/** Delete local candles older than the retention window (§16). */
export async function pruneDexCandles(
  chainId: number,
  interval: DexCandleInterval,
  keepAfter: Date,
  tx?: Transaction,
): Promise<number> {
  const table = schema.stockTokenDexPriceCandle;
  const executor = tx ?? db;
  // rowCount instead of .returning(): the deleted ids are never consumed, so
  // materializing them just streams rows the caller discards.
  const deleted = await executor
    .delete(table)
    .where(and(eq(table.chainId, chainId), eq(table.interval, interval), lte(table.bucketStart, keepAfter)));
  return deleted.rowCount ?? 0;
}
