import { getCacheRedis } from "@robinhood-agent/queue";

/**
 * Bounded internal metrics snapshot (§23.1): counters stored in Valkey with
 * bounded TTL, exposed through the gateway health/metrics endpoint. Avoids
 * high-cardinality raw task/message IDs in metric keys.
 */
export const A2A_METRIC_KEYS = {
  requestsByOperation: (operation: string) => `rhac:a2a:metrics:requests:${operation}`,
  authenticatedDenied: "rhac:a2a:metrics:auth:denied",
  versionRejected: "rhac:a2a:metrics:version:rejected",
  tasksByState: (state: string) => `rhac:a2a:metrics:tasks:${state}`,
  eventsPersisted: "rhac:a2a:metrics:events:persisted",
  relayGapsRecovered: "rhac:a2a:metrics:relay:gaps",
  pushDelivered: "rhac:a2a:metrics:push:delivered",
  pushRetried: "rhac:a2a:metrics:push:retried",
  pushDeadLettered: "rhac:a2a:metrics:push:dead-lettered",
  delegationByConnection: (connectionId: string) => `rhac:a2a:metrics:delegation:${connectionId.slice(0, 12)}`,
  cardSignatureResults: (result: string) => `rhac:a2a:metrics:card-signature:${result}`,
} as const;

export async function incrementMetric(key: string, by = 1): Promise<void> {
  const redis = getCacheRedis();
  // EXPIRE only when the counter was just created (incrby returned `by`):
  // skipping the second round trip on every increment avoids 2 RTTs per event
  // and keeps the TTL from being refreshed by hot counters.
  const value = await redis.incrby(key, by).catch(() => 0);
  if (value === by) await redis.expire(key, 86_400).catch(() => undefined);
}

export async function readMetricSnapshot(keys: readonly string[]): Promise<Record<string, number>> {
  const redis = getCacheRedis();
  const values = await redis.mget([...keys]).catch(() => null);
  const result: Record<string, number> = {};
  if (values === null) {
    for (const key of keys) result[key] = 0;
    return result;
  }
  for (let index = 0; index < keys.length; index += 1) {
    const raw = values[index];
    result[keys[index]!] = raw ? Number(raw) : 0;
  }
  return result;
}
