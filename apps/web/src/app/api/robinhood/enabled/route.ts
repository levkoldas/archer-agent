import { z } from "zod";
import { setRobinhoodConnectionEnabled } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const inputSchema = z.object({ enabled: z.boolean() });
export const runtime = "nodejs";

export async function PATCH(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `robinhood-toggle:${session.user.id}`);
    const input = inputSchema.parse(await request.json());
    const updated = await setRobinhoodConnectionEnabled(session.user.id, input.enabled);
    return Response.json(
      { enabled: updated.enabled, status: updated.status },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error, { route: "/api/robinhood/enabled" });
  }
}
