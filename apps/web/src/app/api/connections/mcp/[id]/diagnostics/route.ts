import { z } from "zod";
import { mcpConnectionService } from "@robinhood-agent/mcp";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

/** Bounded structured diagnostics (C-19). */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const result = await mcpConnectionService.diagnostics(session.user.id, id);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/mcp/[id]/diagnostics" });
  }
}
