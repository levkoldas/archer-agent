import { z } from "zod";
import { a2aConnectionService } from "@robinhood-agent/a2a";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication } from "@/lib/session";

const paramsSchema = z.object({ connectionId: z.uuid() });
export const runtime = "nodejs";

/** Staged credential rotation for A2A connections (§5.6). */
export async function POST(request: Request, context: { params: Promise<{ connectionId: string }> }) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `a2a:${session.user.id}`);
    const { connectionId } = paramsSchema.parse(await context.params);
    const result = await a2aConnectionService.rotateCredential(session.user.id, connectionId);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/agents/[connectionId]/credentials/rotate" });
  }
}
