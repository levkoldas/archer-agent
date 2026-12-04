import { a2aConnectionService } from "@robinhood-agent/a2a";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication, requireSession } from "@/lib/session";

export const runtime = "nodejs";

/** A2A agent connections list + create (§17.2). */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const result = await a2aConnectionService.list(session.user.id);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/agents" });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `a2a:${session.user.id}`);
    const result = await a2aConnectionService.create(session.user.id, await request.json());
    return Response.json(result, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/agents" });
  }
}
