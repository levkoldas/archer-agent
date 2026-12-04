import { testRobinhoodMcpConnection } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `robinhood-test:${session.user.id}`);
    return Response.json(await testRobinhoodMcpConnection(session.user.id), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/robinhood/test" });
  }
}
