import { createHash } from "node:crypto";
import { waitForPermit } from "../http/distributed-limiter.js";
/**
 * Blockscout onchain data client (§20, §26).
 *
 * Blockscout is the free data source for the Stock Token chart pipeline. It
 * exposes two distinct JSON-RPC surfaces:
 *
 *  1. PRO API (current `proapi_…` keys): chain-scoped route
 *     `{gateway}/{chainId}/json-rpc`, authenticated with an
 *     `Authorization: Bearer <key>` header. This is the intended surface for
 *     current Blockscout PRO keys — the legacy per-instance `?apikey=` route
 *     is not interchangeable with PRO keys.
 *  2. Per-instance ETH-compatible endpoint (`{instance}/api/eth-rpc`) for
 *     keyless reads and legacy keys; keyless instances default to roughly 3
 *     requests/minute per IP.
 *
 * Every outbound read is paced in-process by a global minimum-interval
 * limiter so the sampler and backfill never trip the provider rate limit
 * regardless of call-site concurrency.
 *
 * This module is transport-only: it speaks JSON-RPC and returns raw hex.
 * ABI decoding lives in the consumers (`feeds.ts`, `feed-directory.ts`).
 */
import {
  BLOCKSCOUT_API_URL_MAINNET,
  BLOCKSCOUT_PRO_API_URL,
  getEnv,
} from "@robinhood-agent/config";

import { robinhoodChainNetwork } from "../networks.js";

const REQUEST_TIMEOUT_MS = 10_000;

type BlockscoutReadErrorCode = "jsonrpc_error" | "http_error" | "rate_limited" | "timeout" | "invalid_response";

class BlockscoutReadError extends Error {
  constructor(
    message: string,
    readonly code: BlockscoutReadErrorCode,
  ) {
    super(message);
    this.name = "BlockscoutReadError";
  }
}

/** True when the configured key is a current Blockscout PRO key (`proapi_…`). */
function isBlockscoutProApiKey(): boolean {
  return configuredApiKey()?.startsWith("proapi_") === true;
}

/**
 * The Blockscout JSON-RPC endpoint that will actually be used: the chain-
 * scoped PRO route when a PRO key is configured, otherwise the configured
 * instance's per-instance `/api/eth-rpc` route.
 */
export function blockscoutRpcUrl(): string {
  if (isBlockscoutProApiKey()) return blockscoutProRpcUrl();
  return blockscoutInstanceRpcUrl();
}

/** Legacy per-instance ETH-compatible JSON-RPC route (`{instance}/api/eth-rpc`). */
function blockscoutInstanceRpcUrl(): string {
  const env = getEnv();
  const base = env.BLOCKSCOUT_API_URL || BLOCKSCOUT_API_URL_MAINNET;
  return `${base.replace(/\/+$/, "")}/api/eth-rpc`;
}

/** PRO API JSON-RPC route for the configured Robinhood Chain network. */
function blockscoutProRpcUrl(): string {
  const env = getEnv();
  const gateway = (env.BLOCKSCOUT_PRO_API_URL || BLOCKSCOUT_PRO_API_URL).replace(/\/+$/, "");
  const chainId = robinhoodChainNetwork().id;
  return `${gateway}/${chainId}/json-rpc`;
}

function configuredApiKey(): string | undefined {
  const key = getEnv().BLOCKSCOUT_API_KEY;
  return key && key.length > 0 ? key : undefined;
}

/**
 * Effective outbound requests-per-second ceiling. Keyless deployments and
 * legacy (non-`proapi_`) keys are clamped to the public per-IP limit
 * (~3 req/min) — a non-PRO key does not unlock keyed throughput on the
 * instance endpoint. Only a configured PRO key uses `BLOCKSCOUT_MAX_RPS`.
 */
function blockscoutMaxRps(): number {
  if (!isBlockscoutProApiKey()) return 0.05; // 3 requests/minute public per-IP limit
  return Math.max(1, getEnv().BLOCKSCOUT_MAX_RPS);
}

// Global (per-process) minimum-interval pacing shared by every caller.
let lastRequestAt = 0;
function nextSlot(intervalMs: number): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, lastRequestAt + intervalMs - now);
  lastRequestAt = Math.max(lastRequestAt + intervalMs, now);
  if (wait <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, wait));
}

let requestCounter = 0;

/** Shared bounded 429/5xx retry honoring Retry-After. Throws BlockscoutReadError. */
async function blockscoutPost(
  url: URL,
  headers: Record<string, string>,
  body: string,
  methodLabel: string,
  maxRetries: number,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    await waitForPermit("blockscout", "public-read", { ratePerSecond: blockscoutMaxRps(), burst: 1 }, { apiAccountId: createHash("sha256").update(configuredApiKey() ?? "public").digest("hex").slice(0,24), timeoutMs: 5000 });
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new BlockscoutReadError(
        `Blockscout RPC ${methodLabel} unreachable: ${error instanceof Error ? error.message : String(error)}`,
        "timeout",
      );
    }
    if (response.status === 429) {
      if (attempt < maxRetries) {
        const retryAfter = Number(response.headers.get("retry-after") ?? "0");
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1_000;
        await response.body?.cancel();
        if (waitMs > 5_000) throw new BlockscoutReadError("Blockscout Retry-After exceeds request budget", "rate_limited");
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }
      throw new BlockscoutReadError(`Blockscout RPC ${methodLabel} rate limited (HTTP 429)`, "rate_limited");
    }
    if (!response.ok) {
      throw new BlockscoutReadError(`Blockscout RPC ${methodLabel} returned HTTP ${response.status}`, "http_error");
    }
    return response;
  }
}

/**
 * POST one JSON-RPC 2.0 call to the Blockscout ETH-compatible endpoint.
 * Paced in-process by `blockscoutMaxRps()`; pass `{ paced: false }` for a
 * single low-frequency request (e.g. the startup preflight) that must not
 * queue behind the limiter. Resolves with the decoded `result`; throws
 * `BlockscoutReadError` on transport or JSON-RPC failures. A bounded retry
 * with Retry-After-aware backoff handles transient 429s.
 *
 * Authentication is endpoint-specific: a PRO key (`proapi_…`) is sent as an
 * `Authorization: Bearer` header to the chain-scoped PRO route; a legacy key
 * is sent as `?apikey=` to the per-instance route; keyless reads carry no
 * credentials.
 */
async function blockscoutRpc<T>(
  method: string,
  params: unknown[] = [],
  opts: { paced?: boolean; maxRetries?: number } = {},
): Promise<T> {
  if (opts.paced !== false) {
    const intervalMs = 1000 / blockscoutMaxRps();
    await nextSlot(intervalMs);
  }
  const id = ++requestCounter;
  const apiKey = configuredApiKey();
  const url = new URL(blockscoutRpcUrl());
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (isBlockscoutProApiKey()) {
    headers["authorization"] = `Bearer ${apiKey}`;
  } else if (apiKey) {
    url.searchParams.set("apikey", apiKey);
  }

  const response = await blockscoutPost(
    url,
    headers,
    JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    method,
    opts.maxRetries ?? 1,
  );

  const payload: unknown = await response.json().catch(() => null);
  if (typeof payload !== "object" || payload === null) {
    throw new BlockscoutReadError(`Blockscout RPC ${method} returned a non-JSON body`, "invalid_response");
  }
  const result = (payload as { result?: unknown }).result;
  if (result === undefined) {
    const error = (payload as { error?: { message?: string; code?: number } }).error;
    throw new BlockscoutReadError(
      `Blockscout RPC ${method} error: ${error?.message ?? JSON.stringify(error) ?? "unknown"}`,
      "jsonrpc_error",
    );
  }
  return result as T;
}

/** eth_blockNumber — latest chain height (used by the preflight check). */
export async function blockscoutBlockNumber(): Promise<bigint> {
  const value = await blockscoutRpc<string>("eth_blockNumber", [], { paced: false });
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new BlockscoutReadError("eth_blockNumber returned an unexpected payload", "invalid_response");
  }
  return BigInt(value);
}
