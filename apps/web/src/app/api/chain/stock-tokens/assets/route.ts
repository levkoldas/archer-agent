import { listStockTokens } from "@robinhood-agent/robinhood-chain";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/stock-tokens/assets — dynamic Stock Token registry (§17.2). */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const network = robinhoodChainNetwork();
    const tokens = await listStockTokens(network);
    return Response.json(
      {
        chainId: network.id,
        generatedAt: new Date().toISOString(),
        tokens: tokens.map((token) => ({
          uid: token.uid,
          symbol: token.symbol,
          name: token.name,
          status: token.status,
          logo: token.logo ?? null,
          currentMultiplier: token.currentMultiplier?.toFixed() ?? null,
          pendingMultiplier: token.pendingMultiplier?.toFixed() ?? null,
          pendingMultiplierEffectiveAt: token.pendingMultiplierEffectiveAt,
          deployments: token.deployments,
          tradingCapabilities: token.tradingCapabilities,
        })),
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
