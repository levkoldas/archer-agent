import { z } from "zod";
import { getEquityHistoricals } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ symbol: z.string().trim().min(1).max(16) });
const querySchema = z.object({
  interval: z.enum(["5minute", "10minute", "hour", "day", "week"]).default("day"),
  span: z.enum(["day", "week", "month", "year", "5year"]).default("month"),
  bounds: z.enum(["regular", "extended", "trading"]).default("regular"),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function spanToTime(span: z.infer<typeof querySchema>["span"], now: number): string {
  const ms =
    span === "day"
      ? 86_400_000
      : span === "week"
        ? 7 * 86_400_000
        : span === "month"
          ? 30 * 86_400_000
          : span === "year"
            ? 365 * 86_400_000
            : 5 * 365 * 86_400_000;
  return new Date(now - ms).toISOString();
}

/** Normalized OHLCV for Lightweight Charts (§18.1). */
export async function GET(request: Request, context: { params: Promise<{ symbol: string }> }) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(marketDataLimiter, `charts:${session.user.id}`);
    const { symbol } = paramsSchema.parse(await context.params);
    const url = new URL(request.url);
    const query = querySchema.parse(Object.fromEntries(url.searchParams));
    const anchor = Math.floor(Date.now() / 60_000) * 60_000;
    const normalized = await getEquityHistoricals(session.user.id, {
      symbol,
      startTime: spanToTime(query.span, anchor),
      endTime: new Date(anchor).toISOString(),
      interval: query.interval,
      bounds: query.bounds,
    });
    return Response.json(normalized, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
