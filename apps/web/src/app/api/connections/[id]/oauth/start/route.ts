import { z } from "zod";
import { startMcpOAuth } from "@robinhood-agent/mcp";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
const inputSchema = z.object({ enableAfterConnect: z.boolean().default(false) }).strict();
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    const input = inputSchema.parse(await request.json().catch(() => ({})));
    return Response.json(await startMcpOAuth({ userId: session.user.id, connectionId: id, ...input }), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]/oauth/start" });
  }
}
