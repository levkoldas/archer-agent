import { z } from "zod";
import { mcpConnectionService } from "@robinhood-agent/mcp";
import { getRobinhoodConnection, testRobinhoodMcpConnection } from "@robinhood-agent/robinhood";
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
      return Response.json(await testRobinhoodMcpConnection(session.user.id), {
        headers: { "cache-control": "no-store" },
      });
    }
    return Response.json(await mcpConnectionService.test(session.user.id, id), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]/test" });
  }
}
