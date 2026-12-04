import { z } from "zod";
import { getEquityQuotes, getOptionQuotes, getCryptoQuotes } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const querySchema = z.object({
  symbols: z.string().min(1),
  assetClass: z.enum(["equity", "option", "crypto"]).default("equity"),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Batched quotes (§16.1). Cached for 2 seconds (§16.3). */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(marketDataLimiter, `quotes:${session.user.id}`);
    const url = new URL(request.url);
    const query = querySchema.parse(Object.fromEntries(url.searchParams));
    const symbols = query.symbols
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 20);
    let quotes: unknown;
    if (query.assetClass === "option") quotes = await getOptionQuotes(session.user.id, symbols);
    else if (query.assetClass === "crypto") quotes = await getCryptoQuotes(session.user.id, symbols);
    else quotes = await getEquityQuotes(session.user.id, symbols);
    return Response.json(
      { quotes, asOf: new Date().toISOString() },
      { headers: { "cache-control": "private, max-age=2" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
