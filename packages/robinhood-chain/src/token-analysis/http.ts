import { recordExternalReadEvent } from "@robinhood-agent/cache";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { cacheKeys, externalReadCache, fingerprint, policy, currentReadMemo, httpCacheAdmission } from "@robinhood-agent/cache";
import { createGuardedFetch } from "@robinhood-agent/remote-security";
import { analysisEvidenceSchema, type AnalysisEvidence, type AnalysisReason } from "@robinhood-agent/shared";
import { deferProviderRequests, waitForPermit, RateLimitWaitError } from "../http/distributed-limiter.js";

const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export class AnalysisProviderError extends Error {
  constructor(
    readonly reason: AnalysisReason,
    readonly provider: string,
    options?: ErrorOptions,
  ) {
    super(`${provider}: ${reason}`, options);
  }
}
export interface AnalysisHttpOptions {
  provider: string;
  url: URL;
  schema: z.ZodType;
  signal: AbortSignal;
  rate: number;
  bucket?: string;
  headers?: Record<string, string>;
  cacheSeconds?: number;
  maxBytes?: number;
  sourceKind?: AnalysisEvidence["sourceKind"];
  operationVersion?: string;
}
export async function analysisHttp<T>(
  options: AnalysisHttpOptions & { schema: z.ZodType<T>; validate?: (value: T) => void },
): Promise<{ value: T; evidence: AnalysisEvidence }> {
  const { provider, url, signal, schema } = options;
  const account = createHash("sha256")
    .update(
      provider === "blockscout"
        ? (url.searchParams.get("apikey") ?? "public")
        : JSON.stringify(options.headers ?? {}) + (url.searchParams.get("apikey") ?? "public"),
    )
    .digest("hex")
    .slice(0, 24);
  signal.throwIfAborted();
  const decoder = z.object({ value: schema, evidence: analysisEvidenceSchema });
  const identity = {
    environment: getEnv().NODE_ENV, provider, operation: url.pathname,
    configuration: fingerprint([
      url.toString(), options.headers ?? {}, options.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES, options.sourceKind ?? "explorer",
    ]),
    decoderVersion: options.operationVersion ?? "2", scope: account, revision: "0", arguments: {},
  };
  const cachePolicy = policy(`analysis.${provider}.http`, (options.cacheSeconds ?? 0) * 1000);
  const read = (readSignal: AbortSignal) => externalReadCache.read({
    identity, policy: cachePolicy,
    codec: {
      encode: (value: { value: T; evidence: AnalysisEvidence }) => decoder.parse(value),
      decode: (value: unknown) => { const parsed = decoder.parse(value); options.validate?.(parsed.value); return parsed; },
    },
    signal: readSignal,
    loader: ownedSignal => origin({ ...options, signal: ownedSignal }, account),
  });
  const memo = currentReadMemo();
  const result = memo ? await memo.read(cacheKeys(identity, cachePolicy).digest, read, signal) : await read(signal);
  signal.throwIfAborted();
  return result.observation.payload;
}
async function origin<T>(options: AnalysisHttpOptions & { schema: z.ZodType<T>; validate?: (value: T) => void }, account: string) {
  const { provider, url, signal, schema } = options;
  const bucket = options.bucket ?? "public-read";
  const fetcher = createGuardedFetch({
    origin: url.origin,
    timeoutMs: 8000,
    maxResponseBytes: options.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
  });
  for (let attempt = 0; attempt <= 2; attempt++) {
    signal.throwIfAborted();
    try {
      await waitForPermit(
        provider,
        bucket,
        { ratePerSecond: options.rate, burst: Math.max(1, Math.ceil(options.rate)) },
        { apiAccountId: account, timeoutMs: 2000, abortSignal: signal },
      );
      recordExternalReadEvent({ policy: "transport.read", provider: provider, outcome: "transport_attempt", durationMs: 0 });
      const started = performance.now();
      const response = await fetcher(url, {
        headers: { accept: "application/json", ...options.headers },
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        redirect: "manual",
      });
      const timing = { receivedAt: Date.now(), responseDelayMs: performance.now() - started };
      if (!response.ok) {
        await response.body?.cancel();
        const reason: AnalysisReason =
          response.status === 429
            ? "provider_rate_limited"
            : [401, 403].includes(response.status)
              ? "entitlement_required"
              : "provider_error";
        if (response.status === 429 || response.status >= 500) {
          const retry = response.headers.get("retry-after")?.trim();
          const parsed = retry ? /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now() : NaN;
          const retryMs = Number.isSafeInteger(parsed) ? Math.max(250, parsed) : 250 * 2 ** attempt;
          if (response.status === 429) {
            await deferProviderRequests(provider, bucket, Math.max(1_000, retryMs), account);
          }
          if (attempt < 2 && retryMs <= 4_000) {
            await delay(retryMs + Math.floor(Math.random() * 100), undefined, { signal });
            continue;
          }
        }
        throw new AnalysisProviderError(reason, provider);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const payloadHash = createHash("sha256").update(bytes).digest("hex");
      let value: T;
      try {
        value = schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
      } catch (cause) {
        throw new AnalysisProviderError("schema_drift", provider, { cause });
      }
      try { options.validate?.(value); } catch (cause) { throw new AnalysisProviderError("schema_drift", provider, { cause }); }
      signal.throwIfAborted();
      const normalizedHash = createHash("sha256").update(JSON.stringify(value)).digest("hex");
      const observedAt = new Date().toISOString(),
        safeUrl = new URL(url);
      safeUrl.search = "";
      safeUrl.hash = "";
      const evidence = analysisEvidenceSchema.parse({
        id: `ev-${provider}-${payloadHash.slice(0, 32)}`,
        provider,
        adapterVersion: options.operationVersion ?? "2",
        sourceUrl: safeUrl.toString(),
        observedAt,
        sourceAsOf: null,
        chainId: 4663,
        blockNumber: null,
        blockHash: null,
        transactionHash: null,
        logIndex: null,
        scope: "public",
        payloadHash,
        normalizedHash,
        sourceKind: options.sourceKind ?? "explorer",
        coverage: {
          fromBlock: null,
          toBlock: null,
          from: null,
          to: null,
          complete: false,
          observations: 1,
          policy: "provider observation; source timestamp and completeness require field-specific evidence",
        },
        licensePolicyId: provider === "coingecko" ? "coingecko-derived-only-v1" : "attribution-derived-v1",
        exportAllowed: provider !== "coingecko",
        originalEvidenceExpired: true,
        excerpt: null,
      });
      return { payload: { value, evidence }, originObservedAt: observedAt, ...httpCacheAdmission(response.headers, (options.cacheSeconds ?? 0) * 1000, timing, Object.keys(options.headers ?? {})) };
    } catch (error) {
      if (error instanceof AnalysisProviderError) throw error;
      if (error instanceof RateLimitWaitError) throw new AnalysisProviderError("provider_rate_limited", provider);
      if (attempt === 2 || signal.aborted)
        throw new AnalysisProviderError(signal.aborted ? "budget_exhausted" : "provider_error", provider);
      await delay(250 * 2 ** attempt, undefined, { signal });
    }
  }
  throw new AnalysisProviderError("provider_error", provider);
}
