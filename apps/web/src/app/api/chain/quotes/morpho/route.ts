import { z } from "zod";
import { getCacheRedis } from "@robinhood-agent/queue";
import { discoverMarketsFromApi } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const morphoQuoteSchema = z.object({
  chainId: z.number().int().default(4663),
  marketId: z.string().optional(),
  vaultAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Market discovery changes rarely (new markets appear over days, not per
// request). Cache the external Morpho API call server-side so concurrent
// viewers share one fetch instead of stampeding the upstream.
const MORPHO_MARKETS_CACHE_TTL_SECONDS = 300;

function morphoMarketsCacheKey(chainId: number): string {
  return `rhac:cache:chain:morpho-markets:v1:${chainId}`;
}

/**
 * POST /api/chain/quotes/morpho — Morpho market DISCOVERY (§27). This endpoint
 * returns market discovery only; it is NOT a quote: user-provided economic
 * inputs do not influence any returned transaction/economics. Market-specific
 * quotes are produced through the application-owned proposal pipeline.
 */
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = morphoQuoteSchema.parse(await request.json());
    const redis = getCacheRedis();
    const cacheKey = morphoMarketsCacheKey(input.chainId);
    const cached = await redis.get(cacheKey);
    const markets = cached
      ? (JSON.parse(cached) as Awaited<ReturnType<typeof discoverMarketsFromApi>>)
      : await discoverMarketsFromApi(input.chainId);
    if (!cached) {
      await redis.set(cacheKey, JSON.stringify(markets), "EX", MORPHO_MARKETS_CACHE_TTL_SECONDS).catch(() => undefined);
    }
    return Response.json(
      {
        endpoint: "market_discovery",
        chainId: input.chainId,
        markets: markets.slice(0, 50),
        note: "Market discovery via the Morpho API; critical state is verified onchain. This is not an economic quote — user inputs do not influence any transaction.",
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
