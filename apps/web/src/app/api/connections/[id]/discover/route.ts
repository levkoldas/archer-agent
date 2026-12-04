import { z } from "zod";
import { mcpConnectionService } from "@robinhood-agent/mcp";
import { getRobinhoodConnection, listRobinhoodConnectionTools, verifyRobinhoodMcpConnection } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    const robinhood = await getRobinhoodConnection(session.user.id);
    if (robinhood?.id === id) {
      // Rediscovery forces a fresh tools/list through the consolidated
      // verification pipeline (never an initialization-only "ready" state).
      await verifyRobinhoodMcpConnection(session.user.id, { reason: "rediscovery" });
      return Response.json(await listRobinhoodConnectionTools(session.user.id), {
        headers: { "cache-control": "no-store" },
      });
    }
    return Response.json(await mcpConnectionService.discover(session.user.id, id, true), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]/discover" });
  }
}
