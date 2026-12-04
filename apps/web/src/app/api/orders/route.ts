import { z } from "zod";
import { listOpenOrders, listTradeActivity } from "@robinhood-agent/trade-service";
import { apiError } from "@/lib/api-errors";
import { toActivityRow } from "@/lib/orders-activity";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const querySchema = z.object({
  filter: z.enum(["open", "recent", "history"]).default("recent"),
  limit: z.coerce.number().int().min(1).max(250).optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Durable order/intent activity (§16.1). */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(marketDataLimiter, `orders:${session.user.id}`);
    const query = querySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
    const rows =
      query.filter === "open"
        ? await listOpenOrders(session.user.id)
        : await listTradeActivity(session.user.id, query.limit ?? 100);
    return Response.json(
      {
        filter: query.filter,
        orders: rows.map(toActivityRow),
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
