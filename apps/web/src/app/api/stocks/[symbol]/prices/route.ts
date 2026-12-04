import { z } from "zod";
import {
  buildStockTokenRhjPriceResponse,
  getCachedStockTokenRhjPrice,
} from "@robinhood-agent/chain-service";
import { resolveRhjStockTokenBySymbol, STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { NotFound, RhjPriceInitializing } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ symbol: z.string().trim().min(1).max(16) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRICES_CACHE_CONTROL = "private, no-store";

/**
 * GET /api/stocks/:symbol/prices — live Robinhood RHJ underlying-equity quote
 * (§1-§7, §24-§26).
 *
 * Source semantics: `robinhood_rhj_rest` / `raw_underlying_equity_bid_ask`.
 * The quote is the raw underlying bid/ask from RHJ `/prices/{symbol}` — never
 * multiplier adjusted; the multiplier-adjusted Stock Token reference value is
 * derived via `stockTokenEquivalent`. Historical execution-market data for
 * the selected Stock Token/USDG pair is served by `/api/stocks/:symbol/chart`
 * through the DEX Screener embed (never the RHJ reference series).
 *
 * The route makes zero upstream requests: it resolves the symbol against
 * Archer's persisted canonical RHJ registry (404 for unknown/non-canonical
 * tickers — arbitrary upstream symbols are never forwarded) and then reads
 * the worker-owned Valkey snapshot (503 `rhj_price_initializing` when no
 * snapshot has ever been collected). Browsers never call Robinhood; one
 * global worker sweep keeps upstream load independent of user count.
 */
export async function GET(request: Request, context: { params: Promise<{ symbol: string }> }) {
  try {
    await requireSession(request);
    const { symbol } = paramsSchema.parse(await context.params);
    const upperSymbol = symbol.toUpperCase();

    const token = await resolveRhjStockTokenBySymbol(STOCK_TOKEN_CHAIN_ID, upperSymbol);
    if (!token) {
      throw new NotFound("Stock Token was not found in the canonical registry");
    }
    const expectedAddress = new URL(request.url).searchParams.get("tokenAddress");
    if (expectedAddress && expectedAddress.toLowerCase() !== token.tokenAddress.toLowerCase()) {
      throw new NotFound("Stock Token identity changed; refresh its registry identity");
    }

    const snapshot = await getCachedStockTokenRhjPrice(STOCK_TOKEN_CHAIN_ID, upperSymbol);
    if (snapshot?.tokenAddress.toLowerCase() !== token.tokenAddress.toLowerCase()) {
      throw new RhjPriceInitializing(
        `Robinhood RHJ price data is not currently available for ${upperSymbol}.`,
      );
    }

    return Response.json(buildStockTokenRhjPriceResponse(token, snapshot), {
      headers: { "cache-control": PRICES_CACHE_CONTROL },
    });
  } catch (error) {
    return apiError(error);
  }
}
