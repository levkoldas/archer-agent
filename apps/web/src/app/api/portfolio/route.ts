import { getPortfolioSnapshot } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deterministic portfolio snapshot (§10.6): no LLM tokens are spent. */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(marketDataLimiter, `portfolio:${session.user.id}`);
    const url = new URL(request.url);
    const force = url.searchParams.get("refresh") === "1";
    return Response.json(await getPortfolioSnapshot(session.user.id, force ? "refresh" : "normal"), {
      headers: { "cache-control": "private, no-store" },
    });
  } catch (error) {
    return apiError(error);
  }
}
