import { z } from "zod";
import { getStockTokenReferenceAndDexMarket } from "@robinhood-agent/chain-service";
import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { NotFound } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ symbol: z.string().min(1).max(16) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/chain/stock-tokens/:symbol/price — Stock Token reference value
 * (Robinhood RHJ) + selected DEX market (§45).
 *
 *   reference.* = RHJ midpoint × currentMultiplier (robinhood_rhj_rest)
 *   dexMarket.* = selected DEX Screener pair execution market (dexscreener)
 *
 * The route reads cached server-side data only (Valkey/PostgreSQL) — it
 * never calls RHJ or DEX Screener directly, and there is no Chainlink/feed/
 * round/sequencer/oracle-pause surface.
 */
export async function GET(request: Request, context: { params: Promise<{ symbol: string }> }) {
  try {
    await requireSession(request);
    const { symbol } = paramsSchema.parse(await context.params);
    const upperSymbol = symbol.toUpperCase();

    const payload = await getStockTokenReferenceAndDexMarket(STOCK_TOKEN_CHAIN_ID, upperSymbol);
    if (!payload) throw new NotFound("Stock Token was not found in the canonical registry");

    return Response.json(
      {
        symbol: payload.symbol,
        tokenAddress: payload.tokenAddress,
        reference: payload.reference,
        dexMarket: payload.dexMarket,
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
