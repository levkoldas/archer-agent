import type { Redis as IORedis } from "ioredis";
import { CACHE_NAMESPACES } from "@robinhood-agent/config";
import { getCacheRedis } from "@robinhood-agent/queue";

/**
 * Fixed-duration rate windows. Increment and set the TTL atomically; NX keeps
 * subsequent requests from extending the window, including rejected requests.
 */
export function createAuthRateLimitStorage(client: IORedis = getCacheRedis()) {
  return {
    async consume(key: string, { window, max }: { window: number; max: number }) {
      const rateKey = `${CACHE_NAMESPACES.auth}rate:${key}`;
      const result = await client.multi()
        .incr(rateKey)
        .expire(rateKey, window, "NX")
        .ttl(rateKey)
        .exec();
      if (!result) throw new Error("Authentication rate-limit transaction aborted");
      for (const [error] of result) if (error) throw error;
      const count = result[0]?.[1];
      const ttl = result[2]?.[1];
      if (typeof count !== "number" || typeof ttl !== "number" || ttl < 0) {
        throw new Error("Authentication rate-limit transaction returned an invalid counter or TTL");
      }
      return count <= max
        ? { allowed: true, retryAfter: null }
        : { allowed: false, retryAfter: Math.max(1, ttl) };
    },
  };
}

