import { z } from "zod";
import { createWatchlist, getWatchlists } from "@robinhood-agent/robinhood";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const createSchema = z.strictObject({ name: z.string().trim().min(1).max(120) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(marketDataLimiter, `watchlists:${session.user.id}`);
    return Response.json(
      { watchlists: await getWatchlists(session.user.id) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error, { route: "/api/watchlists" });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const { name } = await parseJsonRequest(request, createSchema, { maxBytes: 1_024, source: "watchlist_create" });
    const watchlist = await createWatchlist(session.user.id, name);
    return Response.json({ watchlist }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/watchlists" });
  }
}
