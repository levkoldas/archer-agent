import { getTokenLaunchStatus, recordExternalWalletSubmission } from "@robinhood-agent/chain-service";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { Conflict } from "@robinhood-agent/shared";
import { z } from "zod";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const paramsSchema = z.object({ id: z.string().uuid() });
const bodySchema = z.object({
  transactionPlanId: z.string().uuid(),
  transactionHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
}).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = await parseJsonRequest(request, bodySchema, { maxBytes: 1_024, source: "token_launch_submission" });
    const launch = await getTokenLaunchStatus(session.user.id, id);
    if (launch.transactionPlanId !== input.transactionPlanId) throw new Conflict("Transaction plan does not belong to this launch");
    if (launch.transactionHash?.toLowerCase() === input.transactionHash.toLowerCase()) {
      return Response.json(
        { launchId: id, transactionHash: launch.transactionHash, status: launch.status },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const result = await recordExternalWalletSubmission(
      session.user.id,
      input.transactionPlanId,
      robinhoodChainNetwork(),
      input.transactionHash as `0x${string}`,
    );
    return Response.json({ launchId: id, transactionHash: input.transactionHash, status: result.status }, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/[id]/submission" });
  }
}
