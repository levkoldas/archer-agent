import { listRobinhoodConnectionTools, reviewRobinhoodConnectionTools } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { approvalDecisionLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireRecentAuthentication, requireSession } from "@/lib/session";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    return Response.json(await listRobinhoodConnectionTools(session.user.id), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/robinhood/tools" });
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(approvalDecisionLimiter, `robinhood-tool-review:${session.user.id}`);
    return Response.json(await reviewRobinhoodConnectionTools(session.user.id, await request.json()), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/robinhood/tools" });
  }
}
