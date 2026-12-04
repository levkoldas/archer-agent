import {
  buildStockTokenRhjPriceUniverseResponse,
  getCachedStockTokenRhjPriceUniverse,
} from "@robinhood-agent/chain-service";
import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { RhjPriceInitializing } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UNIVERSE_CACHE_CONTROL = "private, no-store";

/**
 * GET /api/stocks/prices — the whole Robinhood RHJ quote universe in one
 * response (§42).
 *
 * The worker maintains an aggregate Valkey snapshot after every sweep, so a
 * 100-row table can be populated from a single request instead of 100
 * per-symbol `/prices` calls. Same semantics as the single-symbol endpoint:
 * raw underlying-equity bid/ask (`robinhood_rhj_rest`), never multiplier
 * adjusted; derived values and freshness are computed at request time.
 *
 * The route makes zero upstream requests — it reads the worker-owned
 * aggregate snapshot only (503 `rhj_price_initializing` while the first
 * sweep is still being collected).
 */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const universe = await getCachedStockTokenRhjPriceUniverse(STOCK_TOKEN_CHAIN_ID);
    if (!universe) {
      throw new RhjPriceInitializing("Robinhood RHJ price data is not currently available.");
    }
    return Response.json(buildStockTokenRhjPriceUniverseResponse(universe), {
      headers: { "cache-control": UNIVERSE_CACHE_CONTROL },
    });
  } catch (error) {
    return apiError(error);
  }
}
