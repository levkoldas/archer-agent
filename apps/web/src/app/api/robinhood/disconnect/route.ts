import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { disconnectRobinhoodAndDisableAutomations, hasAutonomousRobinhoodTrading } from "@/lib/robinhood-disconnect";
import { requireFreshSession, requireStepUpWithin } from "@/lib/session";

export const runtime = "nodejs";

/**
 * Disconnect (§10.4): requires recent authentication and a second factor
 * when autonomous brokerage trading is enabled. Brokerage automations are
 * disabled with the connection; the worker removes their schedules.
 */
export async function POST(request: Request) {
  try {
    const session = await requireFreshSession(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `robinhood-disconnect:${session.user.id}`);
    if (await hasAutonomousRobinhoodTrading(session.user.id)) requireStepUpWithin(session);
    const disabledAutomations = await disconnectRobinhoodAndDisableAutomations(session.user.id);
    return Response.json({ disconnected: true, disabledAutomations }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
