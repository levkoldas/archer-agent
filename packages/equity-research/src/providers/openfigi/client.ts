import type { RequestRateLimiter } from "../sec/client.js";
import { EquityResearchError } from "../../domain/errors.js";
import type { ResearchLogger } from "../../ports/logger.js";
import { silentResearchLogger } from "../../ports/logger.js";
import {
  openFigiMappingJobSchema,
  openFigiMappingResponseSchema,
  type OpenFigiMappingJob,
  type OpenFigiMappingResponse,
} from "./types.js";
import type { ResearchTelemetry } from "../../ports/telemetry.js";
import { silentResearchTelemetry } from "../../ports/telemetry.js";
import { parseRetryAfter, readBoundedBody } from "../http.js";

const OPENFIGI_MAPPING_URL = "https://api.openfigi.com/v3/mapping";

export type OpenFigiObservationCache = {
  read(job: OpenFigiMappingJob, load: () => Promise<OpenFigiMappingResponse[number]>, fresh: boolean): Promise<OpenFigiMappingResponse[number]>;
};

type OpenFigiClientOptions = {
  cache?: OpenFigiObservationCache;
  apiKey?: string;
  batchSize: number;
  timeoutMs: number;
  limiter: RequestRateLimiter;
  fetcher?: typeof fetch;
  logger?: ResearchLogger;
  telemetry?: ResearchTelemetry;
};

export class OpenFigiClient {
  private readonly fetcher: typeof fetch;
  private readonly logger: ResearchLogger;
  private readonly telemetry: ResearchTelemetry;

  constructor(private readonly options: OpenFigiClientOptions) {
    // The current v3 endpoint-specific limit is five unauthenticated mapping
    // jobs (the broader rate-limit table on the same documentation page still
    // mentions ten). Use the more conservative normative endpoint limit.
    const officialMaximum = options.apiKey ? 100 : 5;
    if (options.batchSize < 1 || options.batchSize > officialMaximum) {
      throw new Error(`OpenFIGI batch size must be between 1 and ${officialMaximum}`);
    }
    this.fetcher = options.fetcher ?? fetch;
    this.logger = options.logger ?? silentResearchLogger;
    this.telemetry = options.telemetry ?? silentResearchTelemetry;
  }

  async map(jobs: readonly OpenFigiMappingJob[], options: { fresh?: boolean } = {}): Promise<OpenFigiMappingResponse> {
    const canonical = jobs.map((job) => openFigiMappingJobSchema.parse(job));
    const keyOf = (job: OpenFigiMappingJob) => JSON.stringify(Object.entries(job).sort(([a], [b]) => a.localeCompare(b)));
    const unique = [...new Map(canonical.map((job) => [keyOf(job), job])).values()];
    const mapped = new Map<string, OpenFigiMappingResponse[number]>();
    // Only owned misses enter this bounded batch. Duplicate input slots never consume quota.
    for (let offset = 0; offset < unique.length; offset += 64) {
      const pending: { job: OpenFigiMappingJob; resolve: (value: OpenFigiMappingResponse[number]) => void; reject: (reason: unknown) => void }[] = [];
      let scheduled = false;
      const enqueue = (job: OpenFigiMappingJob) => new Promise<OpenFigiMappingResponse[number]>((resolve, reject) => {
        pending.push({ job, resolve, reject });
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => {
          const batch = pending.splice(0);
          scheduled = false;
          void this.mapUncached(batch.map((item) => item.job)).then(
            (values) => batch.forEach((item, i) => item.resolve(values[i]!)),
            (error: unknown) => batch.forEach((item) => item.reject(error)),
          );
        }, 0);
      });
      const results = await Promise.allSettled(unique.slice(offset, offset + 64).map(async (job) => {
        const value = this.options.cache
          ? await this.options.cache.read(job, () => enqueue(job), options.fresh === true)
          : await enqueue(job);
        mapped.set(keyOf(job), value);
      }));
      const failure = results.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    }
    return canonical.map((job) => structuredClone(mapped.get(keyOf(job))!));
  }

  private async mapUncached(jobs: readonly OpenFigiMappingJob[]): Promise<OpenFigiMappingResponse> {
    const results: OpenFigiMappingResponse = [];
    for (let offset = 0; offset < jobs.length; offset += this.options.batchSize) {
      const batch = jobs
        .slice(offset, offset + this.options.batchSize)
        .map((job) => openFigiMappingJobSchema.parse(job));
      await this.options.limiter.acquire("openfigi-mapping");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);
      const started = performance.now();
      let recorded = false;
      const record = async (status: string, bytes = 0): Promise<void> => {
        if (recorded) return;
        recorded = true;
        await Promise.all([
          this.telemetry.increment("equity_research_provider_requests_total", {
            provider: "openfigi",
            resource: "mapping",
            status,
          }),
          this.telemetry.observe(
            "equity_research_provider_latency_seconds",
            { provider: "openfigi", resource: "mapping" },
            (performance.now() - started) / 1_000,
          ),
          this.telemetry.increment(
            "equity_research_provider_bytes_total",
            { provider: "openfigi", resource: "mapping" },
            bytes,
          ),
        ]).catch(() => undefined);
      };
      try {
        const response = await this.fetcher(OPENFIGI_MAPPING_URL, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            ...(this.options.apiKey ? { "x-openfigi-apikey": this.options.apiKey } : {}),
          },
          body: JSON.stringify(batch),
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        });
        const remaining = response.headers.get("ratelimit-remaining");
        const reset = parseRetryAfter(response.headers.get("ratelimit-reset"));
        if (response.status === 429) {
          await record("429");
          await this.telemetry
            .increment("equity_research_rate_limit_events_total", { provider: "openfigi" })
            .catch(() => undefined);
          const retryAfterSeconds = Math.max(1, parseRetryAfter(response.headers.get("retry-after")) ?? reset ?? 60);
          await this.options.limiter.penalize?.("openfigi-mapping", retryAfterSeconds);
          throw new EquityResearchError("rate_limited", "OpenFIGI rate limit reached", { retryAfterSeconds });
        }
        if (response.status === 401 || response.status === 403) {
          await record(String(response.status));
          throw new EquityResearchError(
            "provider_policy_blocked",
            "OpenFIGI credentials or access policy rejected the request",
          );
        }
        if (response.status >= 400 && response.status < 500) {
          await record(String(response.status));
          throw new EquityResearchError(
            "provider_response_invalid",
            `OpenFIGI rejected the mapping request with HTTP ${response.status}`,
          );
        }
        if (!response.ok) {
          await record(String(response.status));
          const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
          throw new EquityResearchError(
            "provider_unavailable",
            `OpenFIGI returned HTTP ${response.status}`,
            retryAfterSeconds === null ? undefined : { retryAfterSeconds },
          );
        }
        const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
        if (contentType && contentType !== "application/json" && contentType !== "text/json" && !contentType.endsWith("+json")) {
          throw new EquityResearchError("provider_response_invalid", "OpenFIGI returned an unsupported MIME type");
        }
        const bytes = await readBoundedBody(
          response,
          2_000_000,
          () =>
            new EquityResearchError(
              "provider_response_invalid",
              "OpenFIGI response exceeded the configured safety limit",
            ),
        );
        let json: unknown;
        try {
          json = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
        } catch {
          throw new EquityResearchError("provider_response_invalid", "OpenFIGI returned malformed JSON");
        }
        const parsed = openFigiMappingResponseSchema.safeParse(json);
        if (!parsed.success || parsed.data.length !== batch.length) {
          throw new EquityResearchError(
            "provider_response_invalid",
            "OpenFIGI response did not match the request batch",
          );
        }
        if (remaining !== null && Number(remaining) === 0 && reset !== null && reset > 0) {
          await this.options.limiter.penalize?.("openfigi-mapping", reset);
        }
        // V3 marks no match as a warning, but its documented sample still
        // uses the explicit "No identifier found." error for that outcome.
        if (parsed.data.some(({ error }) => error && error !== "No identifier found.")) {
          throw new EquityResearchError("provider_unavailable", "OpenFIGI did not complete a mapping job");
        }
        await record(String(response.status), bytes.byteLength);
        for (const item of parsed.data) results.push(item);
        this.logger.info({ jobs: batch.length, remaining, reset }, "OpenFIGI mapping batch completed");
      } catch (error) {
        await record(error instanceof EquityResearchError ? error.code : "network_error");
        if (error instanceof EquityResearchError) throw error;
        throw new EquityResearchError("provider_unavailable", "OpenFIGI request failed", { cause: String(error) });
      } finally {
        clearTimeout(timeout);
        controller.abort();
      }
    }
    return results;
  }
}
