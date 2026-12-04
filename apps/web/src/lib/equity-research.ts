import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { CachedEquityMarketDataReader } from "@robinhood-agent/chain-service";
import { getEnv, QUEUE_KEY_PREFIX } from "@robinhood-agent/config";
import { EquityResearchDbRepository } from "@robinhood-agent/db";
import {
  EquityBriefContextService,
  EquityResearchReadService,
  createHashResearchTelemetry,
  equityResearchMetricNames,
  researchTelemetryKey,
  systemClock,
} from "@robinhood-agent/equity-research";
import type { FilingListQuery } from "@robinhood-agent/equity-research";
import {
  getCacheRedis,
  getQueue,
  getQueueRedis,
  queueNames,
} from "@robinhood-agent/queue";
import type {
  EquityComparison,
  EquityEvent,
  EquityFiling,
  EquityFinancials,
  EquityOverview,
  EquityPeer,
  EquityScreen,
  EquityUniversePage,
  EquityUniverseQuery,
  ResearchEnvelope,
  ResearchSourceRef,
  SourcedMetric,
} from "@robinhood-agent/shared";
import type { EquityOperationsSnapshot } from "@robinhood-agent/shared";
import { Forbidden } from "@robinhood-agent/shared";

export const equityResearchRepository = new EquityResearchDbRepository();
const marketData = new CachedEquityMarketDataReader();
const researchTelemetry = createHashResearchTelemetry(() => getQueueRedis(), QUEUE_KEY_PREFIX);

// Research envelope TTL cache (§16.4). The universe/screen/overview/compare
// payloads are expensive multi-query aggregates whose ETags are hashes of the
// full payload — every request (including 304 revalidation) recomputes them.
// A short shared TTL serves repeat viewers and 304 checks from Valkey while
// the 60s HTTP max-age remains the freshness boundary.
const RESEARCH_ENVELOPE_CACHE_TTL_SECONDS = 60;

function researchCacheKey(prefix: string, input: unknown): string {
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 24);
  return `rhac:cache:research:envelope:v2:${prefix}:${hash}`;
}

async function cachedResearchEnvelope<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const redis = getCacheRedis();
  const existing = await redis.get(key);
  if (existing) return JSON.parse(existing) as T;
  const value = await loader();
  await redis.set(key, JSON.stringify(value), "EX", RESEARCH_ENVELOPE_CACHE_TTL_SECONDS).catch(() => undefined);
  return value;
}

/**
 * Cached read service: heavy public envelopes are served from Valkey for a
 * short TTL, then recomputed from PostgreSQL on expiry. Personalization is
 * preserved — `overview` still records viewer popularity on cache hits.
 */
class CachedEquityResearchReadService extends EquityResearchReadService {
  // In-process throttle for the popularity side effect on cached overview
  // reads: at most one write per (security, viewer) per window.
  private readonly lastPopularityTouch = new Map<string, number>();
  private static readonly POPULARITY_THROTTLE_MS = 5 * 60_000;

  private touchPopularityThrottled(securityId: string, viewerId: string | null): void {
    if (viewerId === null) return;
    const key = `${securityId}:${viewerId}`;
    const now = Date.now();
    const last = this.lastPopularityTouch.get(key) ?? 0;
    if (now - last < CachedEquityResearchReadService.POPULARITY_THROTTLE_MS) return;
    if (this.lastPopularityTouch.size > 5_000) this.lastPopularityTouch.clear();
    this.lastPopularityTouch.set(key, now);
    void this.repository.touchPopularity(securityId, viewerId).catch(() => undefined);
  }

  override async universe(query: EquityUniverseQuery): Promise<ResearchEnvelope<EquityUniversePage>> {
    return cachedResearchEnvelope(researchCacheKey("universe", query), () => super.universe(query));
  }

  override async screen(input: EquityScreen): Promise<ResearchEnvelope<EquityUniversePage>> {
    return cachedResearchEnvelope(researchCacheKey("screen", input), () => super.screen(input));
  }

  override async compare(input: { securityIds: string[] }): Promise<ResearchEnvelope<EquityComparison>> {
    return cachedResearchEnvelope(researchCacheKey("compare", input), () => super.compare(input));
  }

  override async overview(
    reference: string,
    viewerId: string | null = null,
  ): Promise<ResearchEnvelope<EquityOverview>> {
    const key = researchCacheKey("overview", reference);
    const cached = await getCacheRedis().get(key);
    if (cached) {
      const envelope = JSON.parse(cached) as ResearchEnvelope<EquityOverview>;
      // Popularity is a per-viewer side effect; record it even on cache hits,
      // but throttled in-process so a browsing session does not pay the
      // multi-statement popularity transaction on every overview load of the
      // same security (the counter is approximate by design).
      void this.touchPopularityThrottled(envelope.data.security.id, viewerId);
      return envelope;
    }
    const envelope = await super.overview(reference, viewerId);
    await getCacheRedis()
      .set(key, JSON.stringify(envelope), "EX", RESEARCH_ENVELOPE_CACHE_TTL_SECONDS)
      .catch(() => undefined);
    return envelope;
  }

  // Detail endpoints (financials/metrics/filings/events/peers/sources) are
  // public, security-scoped, slowly-changing data. Serving them from the same
  // short Valkey TTL means every browser navigation stops re-running the
  // multi-query aggregates (including the double `getSecurity` resolution).

  override async financials(
    reference: string,
    input: Parameters<EquityResearchReadService["financials"]>[1],
  ): Promise<ResearchEnvelope<EquityFinancials>> {
    return cachedResearchEnvelope(researchCacheKey("financials", [reference, input]), () =>
      super.financials(reference, input),
    );
  }

  override async metrics(reference: string): Promise<ResearchEnvelope<SourcedMetric[]>> {
    return cachedResearchEnvelope(researchCacheKey("metrics", reference), () => super.metrics(reference));
  }

  override async filings(
    reference: string,
    query: FilingListQuery,
  ): Promise<ResearchEnvelope<{ items: EquityFiling[]; nextCursor: string | null }>> {
    return cachedResearchEnvelope(researchCacheKey("filings", [reference, query]), () =>
      super.filings(reference, query),
    );
  }

  override async events(reference: string, limit: number): Promise<ResearchEnvelope<EquityEvent[]>> {
    return cachedResearchEnvelope(researchCacheKey("events", [reference, limit]), () => super.events(reference, limit));
  }

  override async peers(reference: string, limit: number): Promise<ResearchEnvelope<EquityPeer[]>> {
    return cachedResearchEnvelope(researchCacheKey("peers", [reference, limit]), () => super.peers(reference, limit));
  }

  override async sources(reference: string): Promise<ResearchEnvelope<ResearchSourceRef[]>> {
    return cachedResearchEnvelope(researchCacheKey("sources", reference), () => super.sources(reference));
  }
}

export const equityResearchReads = new CachedEquityResearchReadService(
  equityResearchRepository,
  marketData,
  systemClock,
  {
    maxCompareSecurities: getEnv().EQUITY_RESEARCH_MAX_COMPARE_SECURITIES,
    maxScreenResults: getEnv().EQUITY_RESEARCH_MAX_SCREEN_RESULTS,
  },
);
export const equityResearchBriefs = new EquityBriefContextService(
  equityResearchRepository,
  equityResearchRepository,
  marketData,
  researchTelemetry,
);

const telemetryFieldSchema = z.tuple([
  z.enum(["counter", "gauge", "observation_count", "observation_sum"]),
  z.string(),
  z.record(z.string(), z.string()),
]);

export function requireEquityResearchAdmin(userId: string): void {
  const adminIds = new Set(
    getEnv()
      .EQUITY_RESEARCH_ADMIN_USER_IDS.split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  if (!adminIds.has(userId)) throw new Forbidden("Equity Research operations access is restricted");
}

export async function getEquityResearchOperationsSnapshot(): Promise<EquityOperationsSnapshot> {
  const ingestionQueue = getQueue(queueNames.equityResearch);
  const briefQueue = getQueue(queueNames.equityResearchBriefs);
  const [snapshot, ingestionCounts, briefCounts, ingestionFailures, briefFailures, telemetry] = await Promise.all([
    equityResearchRepository.getOperationsSnapshot(),
    ingestionQueue.getJobCounts("wait", "active", "delayed", "failed", "completed"),
    briefQueue.getJobCounts("wait", "active", "delayed", "failed", "completed"),
    ingestionQueue.getJobs("failed", 0, 49, false),
    briefQueue.getJobs("failed", 0, 49, false),
    readResearchTelemetry(),
  ]);
  const failedJobs = [...ingestionFailures, ...briefFailures]
    .sort((left, right) => (right.finishedOn ?? 0) - (left.finishedOn ?? 0))
    .slice(0, 50);
  return {
    ...snapshot,
    queue: {
      waiting: (ingestionCounts["wait"] ?? 0) + (briefCounts["wait"] ?? 0),
      active: (ingestionCounts["active"] ?? 0) + (briefCounts["active"] ?? 0),
      delayed: (ingestionCounts["delayed"] ?? 0) + (briefCounts["delayed"] ?? 0),
      failed: (ingestionCounts["failed"] ?? 0) + (briefCounts["failed"] ?? 0),
      completed: (ingestionCounts["completed"] ?? 0) + (briefCounts["completed"] ?? 0),
    },
    failedJobs: failedJobs.map((job) => ({
      id: job.id ?? "unknown",
      name: job.name,
      attemptsMade: job.attemptsMade,
      failedReason: job.failedReason?.slice(0, 500) ?? null,
      finishedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
    })),
    telemetry,
  };
}

async function readResearchTelemetry(): Promise<EquityOperationsSnapshot["telemetry"]> {
  try {
    const key = researchTelemetryKey(new Date().toISOString().slice(0, 10), QUEUE_KEY_PREFIX);
    const fields = await getQueueRedis().hgetall(key);
    const allowed = new Set<string>(equityResearchMetricNames);
    const direct: EquityOperationsSnapshot["telemetry"] = [];
    const observations = new Map<
      string,
      { name: string; labels: Record<string, string>; count: number; sum: number }
    >();
    for (const [field, rawValue] of Object.entries(fields)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(field) as unknown;
      } catch {
        continue;
      }
      const fieldResult = telemetryFieldSchema.safeParse(parsed);
      if (!fieldResult.success) continue;
      const [kind, name, normalizedLabels] = fieldResult.data;
      if (!allowed.has(name)) continue;
      const value = Number(rawValue);
      if (!Number.isFinite(value)) continue;
      if (kind === "counter" || kind === "gauge") {
        direct.push({ name, labels: normalizedLabels, kind, value });
        continue;
      }
      if (kind !== "observation_count" && kind !== "observation_sum") continue;
      const observationKey = JSON.stringify([name, normalizedLabels]);
      const current = observations.get(observationKey) ?? { name, labels: normalizedLabels, count: 0, sum: 0 };
      if (kind === "observation_count") current.count = value;
      else current.sum = value;
      observations.set(observationKey, current);
    }
    for (const observation of observations.values()) {
      direct.push({
        name: observation.name,
        labels: observation.labels,
        kind: "observation",
        value: observation.count > 0 ? observation.sum / observation.count : 0,
        count: Math.max(0, Math.trunc(observation.count)),
      });
    }
    return direct.sort((left, right) => left.name.localeCompare(right.name)).slice(0, 500);
  } catch {
    return [];
  }
}

/** Browser-private caching keeps authentication ahead of revalidation. The
 * weak validator ignores only the envelope's generation time. */
export function researchPublicResponse<T>(
  request: Request,
  envelope: ResearchEnvelope<T>,
  init: ResponseInit = {},
): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return researchPrivateResponse(envelope, init);
  }
  const version = JSON.stringify({ ...envelope.meta, generatedAt: undefined });
  const etag = `W/"${createHash("sha256").update(version).digest("hex")}"`;
  const headers = {
    ...researchHeaders(etag),
    ...Object.fromEntries(new Headers(init.headers)),
  };
  if (
    (init.status === undefined || init.status === 200) &&
    ifNoneMatchMatches(request.headers.get("if-none-match"), etag)
  ) {
    return new Response(null, { status: 304, headers });
  }
  return Response.json(envelope, { ...init, headers });
}

/** If-None-Match uses weak comparison for GET/HEAD. */
function ifNoneMatchMatches(header: string | null, currentEtag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const normalizedCurrent = currentEtag.replace(/^W\//, "");
  return (header.match(/(?:W\/)?"[^"]*"/g) ?? []).some(
    (candidate) => candidate.replace(/^W\//, "") === normalizedCurrent,
  );
}

export function researchPrivateResponse(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(data, {
    ...init,
    headers: { "cache-control": "private, no-store", ...Object.fromEntries(new Headers(init.headers)) },
  });
}

function researchHeaders(etag: string): Record<string, string> {
  return {
    etag,
    "cache-control": "private, max-age=60, stale-while-revalidate=300",
    "content-type": "application/json; charset=utf-8",
  };
}
