import { z } from "zod";
import { getStockTokenDexChartPayload } from "@robinhood-agent/chain-service";
import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { NotFound } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ symbol: z.string().trim().min(1).max(16) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CHART_CACHE_CONTROL = "private, no-store";

/**
 * GET /api/stocks/:symbol/chart — selected DEX Screener pair chart metadata
 * + local sampled fallback (§29-§30).
 *
 * `symbol` must resolve against Archer's canonical Stock Token registry;
 * arbitrary user-submitted contract or pair addresses are never forwarded.
 * The route reads Valkey/PostgreSQL only — it NEVER calls DEX Screener. The
 * response carries the validated embed URL (derived from the known provider
 * origin + chain slug + persisted pair id) and the locally accumulated
 * selected-pair candles (`sampled_dexscreener_execution_price`), never the
 * RHJ reference series.
 */
export async function GET(request: Request, context: { params: Promise<{ symbol: string }> }) {
  try {
    await requireSession(request);
    const { symbol } = paramsSchema.parse(await context.params);
    const upperSymbol = symbol.toUpperCase();
    const payload = await getStockTokenDexChartPayload(STOCK_TOKEN_CHAIN_ID, upperSymbol);
    if (!payload) throw new NotFound("Stock Token was not found in the canonical registry");
    const expectedAddress = new URL(request.url).searchParams.get("tokenAddress");
    if (expectedAddress && expectedAddress.toLowerCase() !== payload.tokenAddress.toLowerCase()) throw new NotFound("Stock Token identity changed; refresh its registry identity");
    return Response.json(payload, { headers: { "cache-control": CHART_CACHE_CONTROL } });
  } catch (error) {
    return apiError(error);
  }
}
