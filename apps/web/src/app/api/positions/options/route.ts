import { getOptionPositions } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(marketDataLimiter, `positions:${session.user.id}`);
    const positions = await getOptionPositions(session.user.id);
    return Response.json({ positions }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
