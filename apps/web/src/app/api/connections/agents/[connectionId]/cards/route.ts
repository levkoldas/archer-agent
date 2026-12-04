import { z } from "zod";
import { a2aConnectionService } from "@robinhood-agent/a2a";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ connectionId: z.uuid() });
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ connectionId: string }> }) {
  try {
    const session = await requireSession(request);
    const { connectionId } = paramsSchema.parse(await context.params);
    const result = await a2aConnectionService.cardHistory(session.user.id, connectionId);
    return Response.json({ versions: result }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/agents/[connectionId]/cards" });
  }
}
