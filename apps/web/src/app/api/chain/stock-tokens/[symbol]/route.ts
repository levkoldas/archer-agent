import { z } from "zod";
import { getStockToken } from "@robinhood-agent/robinhood-chain";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ symbol: z.string().min(1).max(16) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/stock-tokens/:symbol — Stock Token detail (§39.7). */
export async function GET(request: Request, context: { params: Promise<{ symbol: string }> }) {
  try {
    await requireSession(request);
    const { symbol } = paramsSchema.parse(await context.params);
    const network = robinhoodChainNetwork();
    const token = await getStockToken(network, symbol);
    if (!token) return apiError(new Error("Stock Token was not found in the dynamic registry"));
    return Response.json(
      {
        uid: token.uid,
        symbol: token.symbol,
        name: token.name,
        status: token.status,
        logo: token.logo ?? null,
        currentMultiplier: token.currentMultiplier?.toFixed() ?? null,
        pendingMultiplier: token.pendingMultiplier?.toFixed() ?? null,
        pendingMultiplierEffectiveAt: token.pendingMultiplierEffectiveAt,
        canonicalAddress: token.canonicalForChain?.(network.id),
        deployments: token.deployments,
        tradingCapabilities: token.tradingCapabilities,
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
