import { z } from "zod";
import { mcpConnectionService } from "@robinhood-agent/mcp";
import {
  getRobinhoodConnection,
  listRobinhoodConnectionTools,
  reviewRobinhoodConnectionTools,
} from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication, requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const robinhood = await getRobinhoodConnection(session.user.id);
    if (robinhood?.id === id) {
      const result = await listRobinhoodConnectionTools(session.user.id);
      return Response.json(
        { tools: result?.tools ?? [] },
        {
          headers: { "cache-control": "no-store" },
        },
      );
    }
    const result = await mcpConnectionService.get(session.user.id, id);
    return Response.json({ tools: result.tools }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]/tools" });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    const input: unknown = await request.json();
    const robinhood = await getRobinhoodConnection(session.user.id);
    const result =
      robinhood?.id === id
        ? await reviewRobinhoodConnectionTools(session.user.id, input)
        : await mcpConnectionService.updateTools(session.user.id, id, input);
    return Response.json(result, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]/tools" });
  }
}
