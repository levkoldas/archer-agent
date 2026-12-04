import { getCacheRedis } from "@robinhood-agent/queue";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { getChainStatus } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Chain/sequencer/bridge health is shared, slowly-changing public data and
// costs several RPC calls to compute; a short server-side TTL means every
// polling viewer shares one computation instead of stampeding the RPC.
const CHAIN_STATUS_CACHE_TTL_SECONDS = 15;

function chainStatusCacheKey(chainId: number): string {
  return `rhac:cache:chain:status:v1:${chainId}`;
}

/** GET /api/chain/status — chain + sequencer + bridge health (§38). */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const network = robinhoodChainNetwork();
    const redis = getCacheRedis();
    const cacheKey = chainStatusCacheKey(network.id);
    const cached = await redis.get(cacheKey);
    if (cached) {
      return Response.json(JSON.parse(cached) as unknown, {
        headers: { "cache-control": "private, no-store" },
      });
    }
    const status = await getChainStatus(network);
    await redis.set(cacheKey, JSON.stringify(status), "EX", CHAIN_STATUS_CACHE_TTL_SECONDS).catch(() => undefined);
    return Response.json(status, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
