import { z } from "zod";
import { refreshChainAction, resolveExecutionCapability } from "@robinhood-agent/chain-service";
import { NotFound } from "@robinhood-agent/shared";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
const bodySchema = z.object({
  slippageBps: z.number().int().min(0).max(10_000).optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/actions/:id/refresh — regenerate simulation/approval; a
 * material change invalidates the prior approval (§13).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = bodySchema.parse(await request.json());
    const network = robinhoodChainNetwork();
    const capability = await resolveExecutionCapability(session.user.id, network.id);
    const executionAccountAddress = capability.walletAddress;
    if (!executionAccountAddress) {
      throw new NotFound("No linked execution wallet is available for this account.");
    }
    const prepared = await refreshChainAction(session.user.id, id, {
      network,
      executionAccountAddress,
      ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
    });
    return Response.json(
      {
        id: prepared.intent.id,
        status: prepared.status,
        digest: prepared.digest ?? null,
        denial: prepared.denial ?? null,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
