import { getStockTokenDexChartPayloadByAddress } from "@robinhood-agent/chain-service";
import { NotFound } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchRepository } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stable-security counterpart to the human-facing symbol chart route. This
 * resolves only local identity records and cached PostgreSQL market samples;
 * it never calls DEX Screener or accepts an upstream URL/pair identifier. */
export async function GET(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    const security = await equityResearchRepository.getSecurity(securityId);
    if (!security) throw new NotFound("Equity Research security was not found");
    const payload = await getStockTokenDexChartPayloadByAddress(security.token.chainId, security.token.address);
    if (!payload) throw new NotFound("The canonical Stock Token deployment was not found");
    const expectedAddress = new URL(request.url).searchParams.get("tokenAddress");
    if (expectedAddress && expectedAddress.toLowerCase() !== payload.tokenAddress.toLowerCase()) throw new NotFound("Stock Token identity changed; refresh its registry identity");
    return Response.json(payload, {
      headers: { "cache-control": "private, no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/token-chart" });
  }
}
