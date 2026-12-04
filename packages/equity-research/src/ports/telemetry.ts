export const equityResearchMetricNames = [
  "equity_research_provider_requests_total",
  "equity_research_provider_latency_seconds",
  "equity_research_provider_bytes_total",
  "equity_research_rate_limit_events_total",
  "equity_research_sync_lag_seconds",
  "equity_research_jobs_total",
  "equity_research_job_duration_seconds",
  "equity_research_identity_status_total",
  "equity_research_coverage_total",
  "equity_research_fact_quality_total",
  "equity_research_document_extraction_total",
  "equity_research_brief_total",
] as const;

type EquityResearchMetricName = (typeof equityResearchMetricNames)[number];
type ResearchMetricLabels = Readonly<Record<string, string>>;

/** Small provider-neutral metrics port. Deployments can back this with their
 * existing metrics stack; the worker composition uses shared Valkey so values
 * remain aggregate across replicas without adding a hosted SDK. */
export interface ResearchTelemetry {
  increment(name: EquityResearchMetricName, labels: ResearchMetricLabels, value?: number): Promise<void>;
  observe(name: EquityResearchMetricName, labels: ResearchMetricLabels, value: number): Promise<void>;
  gauge(name: EquityResearchMetricName, labels: ResearchMetricLabels, value: number): Promise<void>;
}

export const silentResearchTelemetry: ResearchTelemetry = {
  increment: () => Promise.resolve(),
  observe: () => Promise.resolve(),
  gauge: () => Promise.resolve(),
};

function researchTelemetryField(
  kind: "counter" | "gauge" | "observation_count" | "observation_sum",
  name: EquityResearchMetricName,
  labels: ResearchMetricLabels,
): string {
  const normalizedLabels = Object.fromEntries(
    Object.entries(labels).sort(([left], [right]) => left.localeCompare(right)),
  );
  return JSON.stringify([kind, name, normalizedLabels]);
}

interface ResearchTelemetryHashClient {
  hincrbyfloat(key: string, field: string, value: number): Promise<unknown>;
  hset(key: string, field: string, value: string): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/** Shared-Valkey implementation used by both web commands and worker jobs.
 * The composition root supplies the deployment's ACL-compatible key prefix. */
export function createHashResearchTelemetry(
  client: () => ResearchTelemetryHashClient,
  keyPrefix = "",
): ResearchTelemetry {
  const key = () => researchTelemetryKey(new Date().toISOString().slice(0, 10), keyPrefix);
  const incrementField = async (field: string, value: number): Promise<void> => {
    if (!Number.isFinite(value)) return;
    const redis = client();
    const storageKey = key();
    await redis.hincrbyfloat(storageKey, field, value);
    await redis.expire(storageKey, 90 * 86_400);
  };
  return {
    increment: async (name, labels, value = 1) =>
      incrementField(researchTelemetryField("counter", name, labels), value),
    observe: async (name, labels, value) => {
      await Promise.all([
        incrementField(researchTelemetryField("observation_count", name, labels), 1),
        incrementField(researchTelemetryField("observation_sum", name, labels), value),
      ]);
    },
    gauge: async (name, labels, value) => {
      if (!Number.isFinite(value)) return;
      const redis = client();
      const storageKey = key();
      await redis.hset(storageKey, researchTelemetryField("gauge", name, labels), String(value));
      await redis.expire(storageKey, 90 * 86_400);
    },
  };
}

export function researchTelemetryKey(day: string, keyPrefix = ""): string {
  return `${keyPrefix}equity-research:telemetry:${day}`;
}
