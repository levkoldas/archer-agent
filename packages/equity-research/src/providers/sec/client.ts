import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { z } from "zod";
import { EquityResearchError } from "../../domain/errors.js";
import type { Clock } from "../../ports/clock.js";
import { systemClock } from "../../ports/clock.js";
import type { ResearchLogger } from "../../ports/logger.js";
import { silentResearchLogger } from "../../ports/logger.js";
import { assertAllowedSecUrl } from "./urls.js";
import type { ResearchTelemetry } from "../../ports/telemetry.js";
import { silentResearchTelemetry } from "../../ports/telemetry.js";
import { parseRetryAfter, readBoundedBody } from "../http.js";

export interface RequestRateLimiter {
  acquire(key: string): Promise<void>;
  penalize?(key: string, retryAfterSeconds: number): Promise<void>;
}

type ConditionalHeaders = { etag?: string; lastModified?: string };
export type SecFetchResult<T> =
  | { status: "not_modified"; retrievedAt: Date; etag: string | null; lastModified: string | null }
  | {
      status: "ok";
      data: T;
      bytes: Uint8Array;
      retrievedAt: Date;
      contentHash: string;
      etag: string | null;
      lastModified: string | null;
      contentType: string | null;
    };

type SecRequestResult =
  | Extract<SecFetchResult<unknown>, { status: "not_modified" }>
  | Omit<Extract<SecFetchResult<unknown>, { status: "ok" }>, "data">;

type SecClientOptions = {
  userAgent: string;
  maxResponseBytes: number;
  timeoutMs: number;
  limiter: RequestRateLimiter;
  fetcher?: typeof fetch;
  clock?: Clock;
  logger?: ResearchLogger;
  maxAttempts?: number;
  telemetry?: ResearchTelemetry;
};

function secResource(url: URL): string {
  if (url.pathname.includes("/submissions/"))
    return url.pathname.includes("-submissions-") ? "submissions_history" : "submissions";
  if (url.pathname.includes("/api/xbrl/companyfacts/")) return "company_facts";
  if (url.pathname.includes("company_tickers")) return "ticker_index";
  if (url.pathname.endsWith("/index.json")) return "filing_index";
  if (url.pathname.includes("/Archives/edgar/data/")) return "filing_document";
  return "other";
}

// TypeScript's standard library still exposes the two-argument reviver.
// Node 24 supplies the original token text as context.source for primitives.
const parseJsonWithSource = JSON.parse as (
  text: string,
  reviver: (key: string, value: unknown, context: { source: string }) => unknown,
) => unknown;

function secAutomatedAccessBlock(bytes: Uint8Array): boolean {
  const prefix = new TextDecoder().decode(bytes.slice(0, 8_192)).trimStart().toLowerCase();
  if (!prefix.startsWith("<!doctype html") && !prefix.startsWith("<html")) return false;
  return [
    "your request originates from an undeclared automated tool",
    "request rate threshold exceeded",
    "<title>sec.gov | access denied",
  ].some((message) => prefix.includes(message));
}

export class SecClient {
  private readonly fetcher: typeof fetch;
  private readonly clock: Clock;
  private readonly logger: ResearchLogger;
  private readonly maxAttempts: number;
  private readonly telemetry: ResearchTelemetry;
  private circuitOpenUntil = 0;

  constructor(private readonly options: SecClientOptions) {
    if (!/\S+\s+(?:[^\s@]+@[^\s@]+|https:\/\/\S+)/.test(options.userAgent)) {
      throw new Error("SEC User-Agent must contain an application name and monitored email or HTTPS contact");
    }
    this.fetcher = options.fetcher ?? fetch;
    this.clock = options.clock ?? systemClock;
    this.logger = options.logger ?? silentResearchLogger;
    this.maxAttempts = options.maxAttempts ?? 4;
    this.telemetry = options.telemetry ?? silentResearchTelemetry;
  }

  async getJson<T>(
    url: URL,
    schema: z.ZodType<T>,
    conditional: ConditionalHeaders = {},
    options: { preserveNumericKeys?: readonly string[] } = {},
  ): Promise<SecFetchResult<T>> {
    const result = await this.request(url, conditional);
    if (result.status === "not_modified") return result;
    const contentType = result.contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (contentType && contentType !== "application/json" && !contentType.endsWith("+json")) {
      throw new EquityResearchError(
        "provider_response_invalid",
        "SEC JSON endpoint returned an unsupported MIME type",
        {
          contentHash: result.contentHash,
          contentType,
        },
      );
    }
    let raw: unknown;
    try {
      const text = new TextDecoder().decode(result.bytes);
      const numericKeys = options.preserveNumericKeys;
      if (numericKeys?.length) {
        const preserve = new Set(numericKeys);
        raw = parseJsonWithSource(text, (key, value, context) =>
          typeof value === "number" && preserve.has(key) ? context.source : value,
        );
      } else {
        raw = JSON.parse(text);
      }
    } catch (error) {
      throw new EquityResearchError("provider_response_invalid", "SEC returned malformed JSON", {
        cause: String(error),
        contentHash: result.contentHash,
      });
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new EquityResearchError("provider_response_invalid", "SEC response did not match the expected schema", {
        contentHash: result.contentHash,
        issues: parsed.error.issues
          .slice(0, 20)
          .map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }
    return { ...result, data: parsed.data };
  }

  async getBytes(
    url: URL,
    conditional: ConditionalHeaders = {},
    maxBytes?: number,
  ): Promise<SecFetchResult<Uint8Array>> {
    const result = await this.request(url, conditional, maxBytes);
    return result.status === "not_modified" ? result : { ...result, data: result.bytes };
  }

  private async request(url: URL, conditional: ConditionalHeaders, maxBytes?: number): Promise<SecRequestResult> {
    assertAllowedSecUrl(url);
    const remainingPenaltyMs = this.circuitOpenUntil - this.clock.now().getTime();
    if (remainingPenaltyMs > 0) {
      throw new EquityResearchError("rate_limited", "SEC circuit breaker is open", {
        retryAfterSeconds: Math.ceil(remainingPenaltyMs / 1_000),
      });
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      await this.options.limiter.acquire("sec-edgar");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);
      const started = performance.now();
      let recorded = false;
      const record = async (status: string, bytes = 0): Promise<void> => {
        if (recorded) return;
        recorded = true;
        const labels = { provider: "sec", resource: secResource(url), status };
        const latencySeconds = (performance.now() - started) / 1_000;
        await Promise.all([
          this.telemetry.increment("equity_research_provider_requests_total", labels),
          this.telemetry.observe(
            "equity_research_provider_latency_seconds",
            { provider: "sec", resource: labels.resource },
            latencySeconds,
          ),
          this.telemetry.increment(
            "equity_research_provider_bytes_total",
            { provider: "sec", resource: labels.resource },
            bytes,
          ),
        ]).catch(() => undefined);
      };
      try {
        const response = await this.fetcher(url, {
          method: "GET",
          headers: {
            accept: "application/json, text/html;q=0.9, text/plain;q=0.8",
            "accept-encoding": "gzip, deflate",
            "user-agent": this.options.userAgent,
            ...(conditional.etag ? { "if-none-match": conditional.etag } : {}),
            ...(conditional.lastModified ? { "if-modified-since": conditional.lastModified } : {}),
          },
          cache: "no-store",
          redirect: "manual",
          signal: controller.signal,
        });
        const latencyMs = Math.round(performance.now() - started);
        if (response.status === 304) {
          await record("304");
          this.logger.debug(
            { host: url.hostname, path: url.pathname, resource: secResource(url), status: 304, latencyMs },
            "SEC request unchanged",
          );
          return {
            status: "not_modified",
            retrievedAt: this.clock.now(),
            etag: response.headers.get("etag"),
            lastModified: response.headers.get("last-modified"),
          };
        }
        if (response.status >= 300 && response.status < 400) {
          await record(String(response.status));
          throw new EquityResearchError("provider_policy_blocked", "SEC redirect was blocked by the host allowlist");
        }
        if (response.status === 403 || response.status === 429) {
          await record(String(response.status));
          await this.telemetry
            .increment("equity_research_rate_limit_events_total", { provider: "sec" })
            .catch(() => undefined);
          const now = this.clock.now().getTime();
          const delay = parseRetryAfter(response.headers.get("retry-after"), now) ?? Math.min(60, 2 ** attempt) + Math.random();
          this.circuitOpenUntil = Math.max(this.circuitOpenUntil, now + delay * 1_000);
          await this.options.limiter.penalize?.("sec-edgar", delay);
          this.logger.warn(
            {
              host: url.hostname,
              path: url.pathname,
              resource: secResource(url),
              status: response.status,
              attempt,
              delay,
            },
            "SEC throttled request",
          );
          throw new EquityResearchError("rate_limited", "SEC temporarily limited automated access", {
            retryAfterSeconds: delay,
          });
        }
        if (response.status === 404) {
          await record("404");
          throw new EquityResearchError("data_not_ingested", "SEC resource was not found");
        }
        if (!response.ok) {
          await record(String(response.status));
          const retryAfter = parseRetryAfter(response.headers.get("retry-after"), this.clock.now().getTime());
          if (response.status >= 500 && retryAfter === null && attempt + 1 < this.maxAttempts) {
            await delay((Math.min(60, 2 ** attempt) + Math.random()) * 1_000);
            continue;
          }
          throw new EquityResearchError(
            "provider_unavailable",
            `SEC returned HTTP ${response.status}`,
            retryAfter === null ? undefined : { retryAfterSeconds: retryAfter },
          );
        }
        const bytes = await readBoundedBody(
          response,
          maxBytes ?? this.options.maxResponseBytes,
          () => new EquityResearchError("document_too_large", "SEC response exceeded the configured byte limit"),
        );
        const contentHash = createHash("sha256").update(bytes).digest("hex");
        if (secAutomatedAccessBlock(bytes)) {
          const delay = 600;
          await record("automated_access_block", bytes.byteLength);
          await this.telemetry
            .increment("equity_research_rate_limit_events_total", { provider: "sec" })
            .catch(() => undefined);
          this.circuitOpenUntil = Math.max(this.circuitOpenUntil, this.clock.now().getTime() + delay * 1_000);
          await this.options.limiter.penalize?.("sec-edgar", delay);
          this.logger.warn(
            {
              host: url.hostname,
              path: url.pathname,
              resource: secResource(url),
              status: response.status,
              attempt,
              delay,
            },
            "SEC returned an automated-access block page",
          );
          throw new EquityResearchError("rate_limited", "SEC temporarily blocked automated access", {
            contentHash,
            contentType: response.headers.get("content-type"),
            retryAfterSeconds: delay,
          });
        }
        await record(String(response.status), bytes.byteLength);
        this.logger.info(
          {
            host: url.hostname,
            path: url.pathname,
            resource: secResource(url),
            status: response.status,
            bytes: bytes.byteLength,
            latencyMs,
            attempt,
          },
          "SEC request completed",
        );
        return {
          status: "ok",
          bytes,
          retrievedAt: this.clock.now(),
          contentHash,
          etag: response.headers.get("etag"),
          lastModified: response.headers.get("last-modified"),
          contentType: response.headers.get("content-type"),
        };
      } catch (error) {
        lastError = error;
        await record(error instanceof EquityResearchError ? error.code : "network_error");
        if (error instanceof EquityResearchError) throw error;
        if (attempt + 1 < this.maxAttempts) {
          await delay((2 ** attempt + Math.random()) * 500);
        }
      } finally {
        clearTimeout(timeout);
        controller.abort();
      }
    }
    throw new EquityResearchError("provider_unavailable", "SEC request failed", { cause: String(lastError) });
  }
}
