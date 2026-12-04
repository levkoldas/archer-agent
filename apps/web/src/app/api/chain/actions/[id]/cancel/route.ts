import { z } from "zod";
import { rejectChainAction } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/chain/actions/:id/cancel — reject the pending approval. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const intent = await rejectChainAction(session.user.id, id);
    return Response.json({ id: intent.id, status: intent.status }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
