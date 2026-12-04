import { getEnv } from "@robinhood-agent/config";
import {
  dexBucketStartFor, getDexChartFallback, getSelectedDexPair, getDexChartHistory,
  resolveRhjStockTokenByAddress, resolveRhjStockTokenBySymbol, resolveRhjStockTokenByUid, STOCK_TOKEN_CHAIN_ID,
} from "@robinhood-agent/db";
import { getAddress } from "viem";
import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { NotFound, ValidationFailed } from "@robinhood-agent/shared";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const intervalSchema = z.enum(["1m", "5m", "1h", "1d"]);
const assetUidSchema = z.string().min(1).max(128);
const tokenAddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const unixSeconds = z.coerce.number().int().positive().max(8_640_000_000_000);
const pageSchema = z.object({
  from: unixSeconds.optional(),
  to: unixSeconds.optional(),
  limit: z.coerce.number().int().min(1).max(5_000).optional(),
  before: unixSeconds.optional(),
  beforePair: z.string().min(1).max(160).optional(),
});

const CANDLES_CACHE_CONTROL = "private, no-store";
const MIN_SAMPLE_STALE_AFTER_MS = 180_000;

const DEFAULT_WINDOW_MS: Record<z.infer<typeof intervalSchema>, number> = {
  "1m": 24 * 3_600_000,
  "5m": 7 * 24 * 3_600_000,
  "1h": 30 * 24 * 3_600_000,
  "1d": 400 * 24 * 3_600_000,
};

// Keep the complete default viewport. The previous hard-coded 1,000-row cap
// truncated a 24h 1m window (~1,440 rows) and a 7d 5m window (~2,016 rows).
const DEFAULT_LIMIT: Record<z.infer<typeof intervalSchema>, number> = {
  "1m": 1_600,
  "5m": 2_200,
  "1h": 1_000,
  "1d": 500,
};

/**
 * GET /api/terminal/markets/:assetUid/candles — locally sampled DEX
 * execution-price candles (§66). `sampled_dexscreener_execution_price`, quote
 * token USDG, first-party sampled history — never the DEX Screener iframe and
 * never a live provider call. Retained for diagnostics/analytics and fallback
 * consumers; the primary Terminal UI uses the provider embed instead.
 * Send the returned `nextCursor` fields as query parameters for older rows;
 * `before` and `beforePair` form an exclusive cursor across pool switches.
 */
export async function GET(request: Request, { params }: { params: Promise<{ assetUid: string }> }) {
  try {
    await requireSession(request);
    const assetUid = assetUidSchema.parse((await params).assetUid);

    const url = new URL(request.url);
    const interval = intervalSchema.parse(url.searchParams.get("interval") ?? "1h");
    const page = pageSchema.parse({
      from: url.searchParams.get("from") ?? undefined,
      to: url.searchParams.get("to") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      before: url.searchParams.get("before") ?? undefined,
      beforePair: url.searchParams.get("beforePair") ?? undefined,
    });
    const now = new Date();
    const to = new Date((page.to ?? Math.floor(now.getTime() / 1000)) * 1000);
    const from = new Date(page.from === undefined ? to.getTime() - DEFAULT_WINDOW_MS[interval] : page.from * 1000);
    if (from > to) throw new ValidationFailed("Candle window start must not follow its end.");
    if ((page.before === undefined) !== (page.beforePair === undefined)) {
      throw new ValidationFailed("Both before and beforePair are required for a candle cursor.");
    }
    const before = page.before !== undefined && page.beforePair !== undefined
      ? { bucketStart: new Date(page.before * 1000), pairId: page.beforePair }
      : undefined;
    const limit = page.limit ?? DEFAULT_LIMIT[interval];
    const asset = await (assetUid.startsWith("symbol:")
      ? resolveRhjStockTokenBySymbol(STOCK_TOKEN_CHAIN_ID, assetUidSchema.parse(assetUid.slice(7)))
      : assetUid.startsWith("token:")
        ? resolveRhjStockTokenByAddress(STOCK_TOKEN_CHAIN_ID, tokenAddressSchema.parse(assetUid.slice(6)))
        : resolveRhjStockTokenByUid(STOCK_TOKEN_CHAIN_ID, assetUid));
    if (!asset?.uid) throw new NotFound("Stock Token was not found in the canonical registry");
    const tokenAddress = getAddress(asset.tokenAddress);

    const state = await getSelectedDexPair(STOCK_TOKEN_CHAIN_ID, tokenAddress);
    const pairAddress = state?.selectedPairId ?? null;
    const rows = await getDexChartHistory(STOCK_TOKEN_CHAIN_ID, tokenAddress, interval, from, to, limit + 1, before);
    const hasMore = rows.length > limit;
    if (hasMore) rows.shift();
    const earliest = rows[0];
    const nextCursor = hasMore && earliest ? {
      before: Math.floor(earliest.bucketStart.getTime() / 1000),
      beforePair: earliest.pairId,
      from: Math.floor(from.getTime() / 1000),
      to: Math.floor(to.getTime() / 1000),
      interval,
      limit,
    } : null;
    const selectedAtMs = pairAddress ? (state?.selectedAt?.getTime() ?? null) : null;
    const isCurrentSelectionRow = (row: (typeof rows)[number]) =>
      pairAddress !== null &&
      row.pairId === pairAddress &&
      (selectedAtMs === null || row.lastObservedAt.getTime() >= selectedAtMs);
    const staleAfterMs = Math.max(getEnv().STOCK_TOKEN_DEX_SAMPLE_SECONDS * 3_000, MIN_SAMPLE_STALE_AFTER_MS);
    const freshFrom = dexBucketStartFor(new Date(now.getTime() - staleAfterMs), 60);
    const [latest] = pairAddress && state?.status === "active"
      ? await getDexChartFallback(STOCK_TOKEN_CHAIN_ID, tokenAddress, pairAddress, "1m", freshFrom, now, 1)
      : [];
    const sampleAgeMs = latest ? now.getTime() - latest.lastObservedAt.getTime() : Infinity;
    const stale = !latest || !isCurrentSelectionRow(latest) || sampleAgeMs < 0 || sampleAgeMs >= staleAfterMs;

    return Response.json(
      {
        assetUid: asset.uid,
        tokenAddress,
        pairAddress,
        selectedAt: pairAddress ? (state?.selectedAt?.toISOString() ?? null) : null,
        source: "sampled_dexscreener_execution_price",
        quoteToken: "USDG",
        nextCursor,
        interval,
        candles: rows.map((candle) => ({
          time: Math.floor(candle.bucketStart.getTime() / 1000),
          pairAddress: candle.pairId,
          currentSelection: isCurrentSelectionRow(candle),
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          sampleCount: candle.sampleCount,
          firstObservedAt: candle.firstObservedAt.toISOString(),
          lastObservedAt: candle.lastObservedAt.toISOString(),
        })),
        generatedAt: new Date().toISOString(),
        stale,
      },
      { headers: { "cache-control": CANDLES_CACHE_CONTROL } },
    );
  } catch (error) {
    return apiError(error);
  }
}
