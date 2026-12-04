import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { getCachedStocksOverview } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OVERVIEW_CACHE_CONTROL = "private, no-store";

/**
 * GET /api/stocks — Stock Token overview (§36-§37).
 *
 * Serves a short-lived projection fenced by the PostgreSQL registry and DEX
 * revisions. Cache misses are built from PostgreSQL and worker-collected RHJ
 * snapshots in Valkey; the request never calls an upstream provider.
 */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const payload = await getCachedStocksOverview(STOCK_TOKEN_CHAIN_ID);
    return Response.json(payload, { headers: { "cache-control": OVERVIEW_CACHE_CONTROL } });
  } catch (error) {
    return apiError(error);
  }
}
