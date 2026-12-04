import { startRobinhoodOAuth } from "@robinhood-agent/robinhood";
import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { connectCallbackLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireRecentAuthentication } from "@/lib/session";

export const runtime = "nodejs";
const inputSchema = z.object({ reconnect: z.boolean().optional() });

/** Begin the Robinhood OAuth flow (§10.4). */
export async function POST(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(connectCallbackLimiter, `robinhood-connect:${session.user.id}`);
    const input = inputSchema.parse(await request.json().catch(() => ({})));
    return Response.json(await startRobinhoodOAuth(session.user.id, { force: input.reconnect === true }), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error);
  }
}
