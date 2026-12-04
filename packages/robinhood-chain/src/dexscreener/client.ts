import { recordExternalReadEvent } from "@robinhood-agent/cache";
import { deferProviderRequests, waitForPermit } from "../http/distributed-limiter.js";
/**
 * DEX Screener public REST client (§7.3, §8). Free documented API — no API
 * key. Endpoints:
 *
 *   GET /token-pairs/v1/{chainId}/{tokenAddress}
 *   GET /tokens/v1/{chainId}/{tokenAddresses}   (<= 30 comma-separated)
 *   GET /latest/dex/pairs/{chainId}/{pairId}
 *
 * Provider limits: 300 requests/minute across the public surface. Archer uses
 * a conservative internal ceiling (`DEXSCREENER_MAX_REQUESTS_PER_MINUTE`,
 * paced as `DEXSCREENER_MAX_REQUESTS_PER_SECOND`) shared by every client
 * instance through one token bucket, so the combined discovery + sampling
 * rate can never exceed the safety ceiling.
 *
 * Request discipline: finite timeout, `Accept: application/json`,
 * `cache: "no-store"`, bounded retry on network errors and 5xx, separate
 * 429 handling honoring `Retry-After`, and NO retry of schema-validation
 * failures (provider drift must never be hammered). Schema drift leaves the
 * caller's last-known-good data intact — the client throws, never fabricates.
 */
import type { Address } from "viem";
import { z } from "zod";
import {
  DEXSCREENER_API_BASE_URL,
  DEXSCREENER_REQUEST_TIMEOUT_MS,
  DEXSCREENER_RETRIES,
  DEXSCREENER_TOKENS_BATCH_SIZE,
  getEnv,
} from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { externalReadCache, fingerprint, jsonCodec, policies, delay, boundedBody, httpCacheAdmission, type ReadMode } from "@robinhood-agent/cache";
import {
  dexScreenerPairResponseSchema,
  dexScreenerTokenPairsResponseSchema,
  dexScreenerTokensResponseSchema,
  type DexScreenerPair,
} from "./schemas.js";

const log = createLogger({ component: "dexscreener-client" });

export type DexReadOptions = { mode?: ReadMode; signal?: AbortSignal };
export interface DexScreenerClientOptions { baseUrl?: string; timeoutMs?: number; retries?: number }
class DexHttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs = 0) { super(`DEX Screener returned HTTP ${status}`); }
}
class DexResponseError extends Error {}

export class DexScreenerClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retries: number;

  constructor(options: DexScreenerClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? DEXSCREENER_API_BASE_URL;
    let timeoutMs = options.timeoutMs ?? DEXSCREENER_REQUEST_TIMEOUT_MS;
    try {
      timeoutMs = options.timeoutMs ?? getEnv().STOCK_TOKEN_DEX_REQUEST_TIMEOUT_MS;
    } catch {
      // env unavailable at import time; fall back to the constant
    }
    this.timeoutMs = timeoutMs;
    this.retries = options.retries ?? DEXSCREENER_RETRIES;
  }

  private assertPairs(pairs: DexScreenerPair[], chainId: string, addresses?: readonly string[], pairId?: string): void {
    const seen = new Set<string>();
    for (const pair of pairs) {
      if (pair.chainId !== chainId || seen.has(pair.pairAddress) || (pairId !== undefined && pair.pairAddress !== pairId) || (addresses && !addresses.includes(pair.baseToken.address.toLowerCase()) && !addresses.includes(pair.quoteToken.address.toLowerCase()))) throw new DexResponseError("DEX Screener response target mismatch");
      seen.add(pair.pairAddress);
    }
  }
  getTokenPairsObservation(chainId: string, tokenAddress: Address, options: DexReadOptions = {}) {
    const address = tokenAddress.toLowerCase();
    return this.request(`/token-pairs/v1/${encodeURIComponent(chainId)}/${address}`, dexScreenerTokenPairsResponseSchema, pairs => this.assertPairs(pairs, chainId, [address]), options);
  }
  async getTokenPairs(chainId: string, tokenAddress: Address, options: DexReadOptions = {}): Promise<DexScreenerPair[]> {
    return (await this.getTokenPairsObservation(chainId, tokenAddress, options)).observation.payload;
  }
  async getObservedPairsForTokens(chainId: string, tokenAddresses: Address[], options: DexReadOptions = {}) {
    const unique = [...new Set(tokenAddresses.map(address => address.toLowerCase()))].sort();
    if (unique.length > 2048) throw new Error("DEX token batch exceeds request budget");
    const results: Array<{ pair: DexScreenerPair; observedAt: string }> = [];
    for (let offset = 0; offset < unique.length; offset += DEXSCREENER_TOKENS_BATCH_SIZE) {
      const batch = unique.slice(offset, offset + DEXSCREENER_TOKENS_BATCH_SIZE);
      const result = await this.request(`/tokens/v1/${encodeURIComponent(chainId)}/${batch.join(",")}`, dexScreenerTokensResponseSchema, pairs => this.assertPairs(pairs, chainId, batch), options);
      results.push(...result.observation.payload.map(pair => ({ pair, observedAt: result.observation.originObservedAt })));
    }
    return results;
  }
  async getPairsForTokens(chainId: string, tokenAddresses: Address[], options: DexReadOptions = {}): Promise<DexScreenerPair[]> {
    return (await this.getObservedPairsForTokens(chainId, tokenAddresses, options)).map(value => value.pair);
  }
  getPairObservation(chainId: string, pairId: string, options: DexReadOptions = {}) {
    return this.request(`/latest/dex/pairs/${encodeURIComponent(chainId)}/${encodeURIComponent(pairId)}`, dexScreenerPairResponseSchema, value => this.assertPairs(value?.pairs ?? [], chainId, undefined, pairId), options);
  }
  async getPair(chainId: string, pairId: string, options: DexReadOptions = {}): Promise<DexScreenerPair | null> {
    return (await this.getPairObservation(chainId, pairId, options)).observation.payload?.pairs?.[0] ?? null;
  }
  private request<T>(path: string, schema: z.ZodType<T>, validate: (value: T) => void, options: DexReadOptions) {
    return externalReadCache.read({
      identity: { environment: getEnv().NODE_ENV, provider: "dexscreener", operation: path, configuration: fingerprint(this.baseUrl), decoderVersion: "2", scope: "public", revision: "0", arguments: {} },
      policy: policies.dexPairs, codec: { ...jsonCodec(schema), decode: value => { const parsed = schema.parse(value); validate(parsed); return parsed; } },
      mode: options.mode ?? "normal", ...(options.signal ? { signal: options.signal } : {}),
      loader: async signal => {
        for (let attempt = 0; ; attempt++) {
          signal.throwIfAborted();
          await waitForPermit("dexscreener", "market", { ratePerSecond: Math.min(4, getEnv().STOCK_TOKEN_DEX_MAX_RPM / 60), burst: 4 }, { timeoutMs: 10_000, abortSignal: signal });
          const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]);
          try {
            recordExternalReadEvent({ policy: "transport.read", provider: "dexscreener", outcome: "transport_attempt", durationMs: 0 });
            const started = performance.now();
            const response = await fetch(`${this.baseUrl}${path}`, { headers: { accept: "application/json" }, signal: requestSignal, cache: "no-store" });
            const timing = { receivedAt: Date.now(), responseDelayMs: performance.now() - started };
            if (!response.ok) {
              await response.body?.cancel();
              const retry = response.headers.get("retry-after");
              const parsedWait = retry ? /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now() : 0;
              const wait = Number.isFinite(parsedWait) ? Math.max(0, parsedWait) : 0;
              if (response.status === 429) {
                await deferProviderRequests("dexscreener", "market", Math.max(1000 * 2 ** attempt, wait));
              }
              throw new DexHttpError(response.status, wait);
            }
            const bytes = await boundedBody(response, 4 * 1024 * 1024, requestSignal);
            const payload = schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
            validate(payload);
            requestSignal.throwIfAborted();
            return { payload, ...httpCacheAdmission(response.headers, policies.dexPairs.freshForMs, timing) };
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof z.ZodError) { log.warn({ issues: error.issues.length }, "DEX Screener schema drift"); throw error; }
            if (error instanceof DexResponseError || error instanceof SyntaxError) throw error;
            if (attempt >= this.retries || (error instanceof DexHttpError && (error.status < 500 && error.status !== 429 || error.retryAfterMs > 4000))) throw error;
            await delay(error instanceof DexHttpError ? Math.max(250, error.retryAfterMs) : 250 * 2 ** attempt, signal);
          }
        }
      },
    });
  }
}

export const dexScreenerClient = new DexScreenerClient();
