import { z } from "zod";
import {
  getWatchlistSymbolOrder,
  mergeWatchlistItemOrder,
  removeWatchlistSymbolFromOrder,
  saveWatchlistSymbolOrder,
} from "@robinhood-agent/db";
import { addToWatchlist, getWatchlistItems, removeFromWatchlist } from "@robinhood-agent/robinhood";
import { createLogger } from "@robinhood-agent/logging";
import { ApiConflictError, apiError, parseApiInput, parseJsonRequest } from "@/lib/api-errors";
import { consumeOrThrow, marketDataLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const route = "/api/watchlists/:id";
const log = createLogger({ component: "watchlist-items" });
const paramsSchema = z.object({ id: z.string().trim().min(1).max(128) });
const itemSchema = z.object({ symbol: z.string().trim().toUpperCase().min(1).max(16) });
const reorderSchema = z.object({
  keys: z.array(z.string().min(1).max(160)).min(2).refine((keys) => new Set(keys).size === keys.length),
  revision: z.string().regex(/^\d{1,20}$/).nullable(),
});
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, { code: "validation_failed", source: "watchlist_id" });
    await consumeOrThrow(marketDataLimiter, `watchlist-items:${session.user.id}`);
    const refresh = new URL(request.url).searchParams.get("refresh") === "1";
    // A membership read started before a concurrent edit must not carry the
    // newer order revision: the next reorder needs to detect that change.
    const savedOrder = await getWatchlistSymbolOrder(session.user.id, id);
    const rawItems = await getWatchlistItems(session.user.id, id, undefined, refresh ? "strict" : "normal");
    return Response.json(
      { items: mergeWatchlistItemOrder(rawItems, savedOrder.keys), revision: savedOrder.revision },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error, { route });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, { code: "validation_failed", source: "watchlist_id" });
    const input = await parseJsonRequest(request, reorderSchema, { maxBytes: 64_000, source: "watchlist_order" });
    await consumeOrThrow(marketDataLimiter, `watchlist-reorder:${session.user.id}`);
    const rawItems = await getWatchlistItems(session.user.id, id, undefined, "strict");
    const known = new Set(rawItems.map((item) => item.key));
    if (input.keys.length !== known.size || input.keys.some((key) => !known.has(key))
      || !(await saveWatchlistSymbolOrder(session.user.id, id, input.keys, input.revision))) {
      throw new ApiConflictError("watchlist_changed");
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route });
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, { code: "validation_failed", source: "watchlist_id" });
    const input = await parseJsonRequest(request, itemSchema, { maxBytes: 1_024, source: "watchlist_item" });
    await addToWatchlist(session.user.id, { watchlistId: id, symbol: input.symbol });
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, { code: "validation_failed", source: "watchlist_id" });
    const { symbol } = parseApiInput(itemSchema, { symbol: new URL(request.url).searchParams.get("symbol") }, {
      code: "validation_failed",
      source: "watchlist_item",
    });
    await removeFromWatchlist(session.user.id, { watchlistId: id, symbol });
    try {
      await removeWatchlistSymbolFromOrder(session.user.id, id, symbol);
    } catch (error) {
      log.error({ err: error, route }, "Robinhood removed the symbol but local order cleanup failed");
      return Response.json({ orderUpdated: false }, { headers: { "cache-control": "no-store" } });
    }
    return Response.json({ orderUpdated: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route });
  }
}
