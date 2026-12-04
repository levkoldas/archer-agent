import { z } from "zod";
import { previewTradeIntent } from "@robinhood-agent/trade-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

/** Re-preview an intent with fresh market data (§16.1). */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const intent = await previewTradeIntent(session.user.id, id);
    return Response.json({ intent }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
