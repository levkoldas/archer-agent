import { z } from "zod";
import { approveChainAction } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { ipHash, requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/chain/actions/:id/approve — bind approval to exact economics (§14). */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const result = await approveChainAction(session.user.id, id, {
      sessionId: session.session.id,
      ipHash: ipHash(request),
    });
    return Response.json(
      {
        id: result.intent.id,
        status: result.intent.status,
        approvalId: result.approval.id,
        message: "Approved. The action is bound to the exact simulated economics and calldata.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
