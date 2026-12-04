import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

/** Staged credential rotation (§5.6): initiates the OAuth flow without
 *  clearing the active credential; replacement validation happens before the
 *  atomic swap. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    const body = (await request.json().catch(() => ({}))) as { enableAfterConnect?: boolean };
    const result =
      body.enableAfterConnect === undefined
        ? await startRotation(session.user.id, id)
        : await startRotation(session.user.id, id, body.enableAfterConnect);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/mcp/[id]/credentials/rotate" });
  }
}

async function startRotation(userId: string, connectionId: string, enableAfterConnect?: boolean) {
  const { getConnection } = await import("@robinhood-agent/mcp/internal");
  const { startMcpOAuth } = await import("@robinhood-agent/mcp");
  const row = await getConnection(userId, connectionId);
  if (row.authType !== "oauth2") {
    // Static credentials are replaced directly through the connection update
    // flow; the staged-rotation endpoint is for OAuth refresh cycles.
    return { ok: true, message: "Static credentials are managed through the connection edit flow." };
  }
  return enableAfterConnect === undefined
    ? startMcpOAuth({ userId, connectionId })
    : startMcpOAuth({ userId, connectionId, enableAfterConnect });
}
