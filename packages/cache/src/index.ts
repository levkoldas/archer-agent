export * from "./key.js";
export * from "./policy.js";
export * from "./observation.js";
export * from "./read-cache.js";
export * from "./single-flight.js";
export * from "./http-policy.js";
export * from "./memo-context.js";

import { createLogger } from "@robinhood-agent/logging";
import { getReadCacheRedis } from "@robinhood-agent/queue";
import type { CacheOutcome } from "./observation.js";
import { ReadCache } from "./read-cache.js";

const log = createLogger({ component: "external-read-cache" });
const counters = new Map<string, number>();
const measurements = new Map<string, { count: number; total: number; max: number }>();
export function recordExternalReadEvent(event: {
  policy: string;
  provider: string;
  outcome: CacheOutcome;
  durationMs: number;
  ageMs?: number;
  bytes?: number;
  originMs?: number;
  cacheWaitMs?: number;
}) {
  const key = `${event.provider}:${event.policy}:${event.outcome}`;
  if (counters.has(key) || counters.size < 256) counters.set(key, (counters.get(key) ?? 0) + 1);
  for (const metric of ["durationMs", "ageMs", "bytes", "originMs", "cacheWaitMs"] as const) {
    const value = event[metric];
    if (value === undefined || !Number.isFinite(value)) continue;
    const identity = `${event.provider}:${event.policy}:${metric}`;
    if (!measurements.has(identity) && measurements.size >= 256) continue;
    const entry = measurements.get(identity) ?? { count: 0, total: 0, max: 0 };
    entry.count++;
    entry.total += value;
    entry.max = Math.max(entry.max, value);
    measurements.set(identity, entry);
  }
  if (Math.random() < 0.01) log.info({ ...event, ...externalReadCache.stats() }, "external_read_observation");
}
export const externalReadCache = new ReadCache({
  redis: getReadCacheRedis,
  log: recordExternalReadEvent,
});
/** Bounded process aggregates; labels contain only provider, registered policy and outcome. */
export function externalReadCacheCounters() {
  return {
    counts: Object.fromEntries(counters),
    measurements: Object.fromEntries(measurements),
    ...externalReadCache.stats(),
  };
}
