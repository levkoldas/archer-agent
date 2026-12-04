import { createHash } from "node:crypto";
import { EquityResearchError } from "../../domain/errors.js";
import type { ResearchLogger } from "../../ports/logger.js";
import { silentResearchLogger } from "../../ports/logger.js";
import { parseEcbCsv, type EcbRateTable } from "./rates.js";
import type { ResearchTelemetry } from "../../ports/telemetry.js";
import { silentResearchTelemetry } from "../../ports/telemetry.js";
import { parseRetryAfter, readBoundedBody } from "../http.js";

const ECB_DAILY_RATES_PATH = "/data/EXR/D..EUR.SP00.A?lastNObservations=1&detail=dataonly&format=csvdata";

export class EcbClient {
  private readonly fetcher: typeof fetch;
  private readonly logger: ResearchLogger;
  private readonly telemetry: ResearchTelemetry;

  constructor(options: {
    fetcher?: typeof fetch;
    logger?: ResearchLogger;
    telemetry?: ResearchTelemetry;
    timeoutMs: number;
    baseUrl?: string;
  }) {
    this.fetcher = options.fetcher ?? fetch;
    this.logger = options.logger ?? silentResearchLogger;
    this.telemetry = options.telemetry ?? silentResearchTelemetry;
    this.timeoutMs = options.timeoutMs;
    const baseUrl = new URL(options.baseUrl ?? "https://data-api.ecb.europa.eu/service");
    if (baseUrl.protocol !== "https:" || baseUrl.hostname !== "data-api.ecb.europa.eu") {
      throw new Error("ECB FX base URL must use the official HTTPS data-api.ecb.europa.eu host");
    }
    this.baseUrl = baseUrl.toString().replace(/\/$/, "");
  }

  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  async latestRates(): Promise<EcbRateTable & { sourceHash: string }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const started = performance.now();
    let recorded = false;
    const record = async (status: string, bytes = 0): Promise<void> => {
      if (recorded) return;
      recorded = true;
      await Promise.all([
        this.telemetry.increment("equity_research_provider_requests_total", {
          provider: "ecb",
          resource: "daily_fx",
          status,
        }),
        this.telemetry.observe(
          "equity_research_provider_latency_seconds",
          { provider: "ecb", resource: "daily_fx" },
          (performance.now() - started) / 1_000,
        ),
        this.telemetry.increment(
          "equity_research_provider_bytes_total",
          { provider: "ecb", resource: "daily_fx" },
          bytes,
        ),
      ]).catch(() => undefined);
    };
    try {
      const url = new URL(`${this.baseUrl}${ECB_DAILY_RATES_PATH}`);
      if (url.protocol !== "https:")
        throw new EquityResearchError("provider_policy_blocked", "ECB endpoint must use HTTPS");
      const response = await this.fetcher(url, {
        headers: { accept: "text/csv" },
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      if (response.status === 429) {
        await record("429");
        await this.telemetry
          .increment("equity_research_rate_limit_events_total", { provider: "ecb" })
          .catch(() => undefined);
        const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after")) ?? 60;
        throw new EquityResearchError("rate_limited", "ECB temporarily rate limited the FX request", {
          retryAfterSeconds,
        });
      }
      if (!response.ok) {
        await record(String(response.status));
        const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
        throw new EquityResearchError(
          "provider_unavailable",
          `ECB returned HTTP ${response.status}`,
          retryAfterSeconds === null ? undefined : { retryAfterSeconds },
        );
      }
      const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
      if (contentType && !["text/csv", "application/csv", "application/vnd.sdmx.data+csv"].includes(contentType)) {
        throw new EquityResearchError("provider_response_invalid", "ECB FX endpoint returned an unsupported MIME type");
      }
      const bytes = await readBoundedBody(
        response,
        2_000_000,
        () => new EquityResearchError("provider_response_invalid", "ECB response too large"),
      );
      const text = new TextDecoder().decode(bytes);
      let table: EcbRateTable;
      try {
        table = parseEcbCsv(text);
      } catch (error) {
        throw new EquityResearchError(
          "provider_response_invalid",
          "ECB FX response did not match the expected CSV schema",
          {
            cause: String(error),
          },
        );
      }
      await record(String(response.status), bytes.byteLength);
      const sourceHash = createHash("sha256").update(bytes).digest("hex");
      this.logger.info({ asOf: table.asOf, currencies: Object.keys(table.rates).length }, "ECB FX table refreshed");
      return { ...table, sourceHash };
    } catch (error) {
      await record(error instanceof EquityResearchError ? error.code : "network_error");
      if (error instanceof EquityResearchError) throw error;
      throw new EquityResearchError("provider_unavailable", "ECB FX request failed", { cause: String(error) });
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
}
