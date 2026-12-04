import { z } from "zod";
import { getTradeIntent } from "@robinhood-agent/trade-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const intent = await getTradeIntent(session.user.id, id);
    if (!intent) return apiError(new Error("Trade intent was not found"));
    return Response.json({ intent }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
