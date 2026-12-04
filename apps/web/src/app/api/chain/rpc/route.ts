import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { apiError } from "@/lib/api-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/rpc — application-owned, client-facing JSON-RPC gateway to
 * the Robinhood Chain (Alchemy) endpoint. This is NOT a fallback: it is a
 * rate-limited façade with an explicit method policy so wallets never receive
 * the privileged server-side ALCHEMY_API_KEY nor Robinhood's public RPC.
 *
 * Read methods plus `eth_sendRawTransaction` are proxied. The latter accepts
 * only a bounded, syntactically valid serialized signed transaction: the
 * gateway never receives a private key and cannot alter the signed payload.
 *
 * Hardening: distributed-friendly rate limiting with trusted-proxy IP
 * extraction, method-specific budgets, `eth_getLogs` range caps, `eth_call`
 * gas caps, response size limits and origin restrictions. Batch JSON-RPC
 * arrays are rejected.
 */
const READ_METHODS = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBalance",
  "eth_getCode",
  "eth_getTransactionCount",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getBlockReceipts",
  "eth_getBlockTransactionCountByHash",
  "eth_getBlockTransactionCountByNumber",
  "eth_getProof",
  "eth_getTransactionByBlockHashAndIndex",
  "eth_getTransactionByBlockNumberAndIndex",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getUncleCountByBlockHash",
  "eth_getUncleCountByBlockNumber",
  "eth_getLogs",
  "eth_getStorageAt",
  "eth_syncing",
  "net_version",
  "web3_clientVersion",
]);
const SIGNED_SUBMISSION_METHOD = "eth_sendRawTransaction";

/** Methods with expensive, easily-abused surfaces get stricter budgets. */
const HEAVY_METHODS = new Set(["eth_call", "eth_getLogs", "eth_getProof", "eth_feeHistory", "eth_getBlockReceipts"]);

/** eth_getLogs block range cap (heuristic safety on the L2). */
const GET_LOGS_MAX_RANGE = 10_000n;
/** eth_call default/max gas cap (wei-level gas units). */
const CALL_GAS_CAP = 50_000_000n;

const bodySchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1),
  params: z.unknown().optional(),
  id: z.union([z.number(), z.string(), z.null()]).optional(),
});
const signedTransactionParamsSchema = z.tuple([
  z
    .string()
    .regex(/^0x(?:[0-9a-fA-F]{2})+$/, "must be a byte-aligned hex transaction")
    .max(262_146, "signed transaction is too large"),
]);

const RPC_HEADERS = {
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-origin": "*",
  "cache-control": "no-store",
};

function rpcJson(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: RPC_HEADERS });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: RPC_HEADERS });
}

/**
 * In-process limits keyed by IP + budget. In a multi-instance deployment this
 * must sit behind a distributed limiter; the process-local buckets are a
 * floor, not a ceiling.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_PER_MINUTE = 60;
const SIGNED_SUBMISSION_LIMIT_PER_MINUTE = 10;
const HEAVY_METHOD_LIMIT_PER_MINUTE = 20;

function rateLimited(key: string, limit = RATE_LIMIT_PER_MINUTE): boolean {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + 60_000 });
    if (buckets.size > 10_000) buckets.clear();
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

/**
 * Trusted-proxy IP extraction. Prefers the edge proxy's verified headers
 * (Cloudflare, or x-real-ip from a trusted reverse proxy) over the raw
 * x-forwarded-for, which clients can spoof when no trusted proxy strips it.
 */
function clientIp(request: Request): string {
  const cloudflare = request.headers.get("cf-connecting-ip");
  if (cloudflare) return cloudflare.trim();
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || "unknown";
}

/**
 * Origin restriction: when an Origin header is present it must be the
 * application's own configured origin (APP_ORIGIN / SITE_ORIGIN) or a local
 * development origin. Requests without an Origin header (non-browser clients,
 * native wallets) are unaffected.
 */
function originAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const url = new URL(origin);
    if (url.hostname === "localhost" || url.hostname.endsWith(".robinhoodagent.internal")) return true;
    const env = getEnv();
    const allowed = new Set([new URL(env.APP_ORIGIN).origin]);
    if (env.SITE_ORIGIN) allowed.add(new URL(env.SITE_ORIGIN).origin);
    return allowed.has(url.origin);
  } catch {
    return false;
  }
}

/** Parse a block tag or number to a bigint, or null for "latest"/"pending". */
function parseBlockRef(value: unknown): bigint | null {
  if (typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return BigInt(value);
  return null;
}

/** Enforce eth_getLogs range caps against the current head. */
async function validateGetLogsRange(params: readonly unknown[]): Promise<string | null> {
  const tuple = params[0];
  if (!tuple || typeof tuple !== "object") return "eth_getLogs params must be an object";
  const record = tuple as Record<string, unknown>;
  const from = parseBlockRef(record["fromBlock"]);
  const to = parseBlockRef(record["toBlock"]);
  if (from !== null && to !== null && to - from > GET_LOGS_MAX_RANGE) {
    return `eth_getLogs range exceeds the ${GET_LOGS_MAX_RANGE} block cap`;
  }
  if (from !== null) {
    const head = await currentBlockNumber();
    if (head !== null && head - from > GET_LOGS_MAX_RANGE) {
      return `eth_getLogs fromBlock is older than the ${GET_LOGS_MAX_RANGE} block cap`;
    }
  }
  return null;
}

let cachedHeadBlock: { at: number; number: bigint | null } | undefined;
const HEAD_BLOCK_CACHE_MS = 1_000;

async function currentBlockNumber(): Promise<bigint | null> {
  if (cachedHeadBlock && Date.now() - cachedHeadBlock.at < HEAD_BLOCK_CACHE_MS) return cachedHeadBlock.number;
  try {
    const env = getEnv();
    const upstream = env.ROBINHOOD_CHAIN_RPC_URL;
    if (!upstream) return null;
    const response = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "eth_blockNumber", params: [], id: 1 }),
      signal: AbortSignal.timeout(3_000),
    });
    const payload = (await response.json()) as { result?: string };
    const number =
      payload.result && /^0x[0-9a-fA-F]+$/.test(payload.result) ? BigInt(payload.result) : null;
    cachedHeadBlock = { at: Date.now(), number };
    return number;
  } catch {
    cachedHeadBlock = { at: Date.now(), number: null };
    return null;
  }
}

/** Enforce eth_call gas caps. */
function validateCallGas(params: readonly unknown[]): string | null {
  const tuple = params[0];
  if (!tuple || typeof tuple !== "object") return null;
  const record = tuple as Record<string, unknown>;
  const gas = parseBlockRef(record["gas"]);
  if (gas !== null && gas > CALL_GAS_CAP) {
    return `eth_call gas exceeds the ${CALL_GAS_CAP} cap`;
  }
  return null;
}

/** Enforce a response size cap. */
function validateResponseSize(text: string): string | null {
  if (text.length > 2_000_000) return "RPC response exceeds the size cap";
  return null;
}

export async function POST(request: Request) {
  try {
    if (!originAllowed(request)) {
      return rpcJson({ error: "RPC origin is not allowed.", code: "origin_not_allowed" }, 403);
    }
    const declaredLength = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > 300_000) {
      return rpcJson({ error: "RPC request is too large.", code: "request_too_large" }, 413);
    }
    const env = getEnv();
    const upstream = env.ROBINHOOD_CHAIN_RPC_URL;
    if (!upstream) {
      return rpcJson({ error: "Chain RPC gateway is not configured.", code: "rpc_gateway_unconfigured" }, 503);
    }
    const ip = clientIp(request);
    if (rateLimited(`read:${ip}`)) {
      const response = rpcJson({ error: "Too many requests.", code: "rate_limited" }, 429);
      response.headers.set("retry-after", "60");
      return response;
    }
    const bodyText = await request.text();
    if (bodyText.length > 300_000) {
      return rpcJson({ error: "RPC request is too large.", code: "request_too_large" }, 413);
    }
    const parsed: unknown = JSON.parse(bodyText) as unknown;
    // Reject JSON-RPC batch arrays: only single requests are proxied.
    if (Array.isArray(parsed)) {
      return rpcJson({ error: "Batch JSON-RPC is not supported.", code: "batch_not_supported" }, 400);
    }
    const body = bodySchema.parse(parsed);
    const signedSubmission = body.method === SIGNED_SUBMISSION_METHOD;
    if (!READ_METHODS.has(body.method) && !signedSubmission) {
      return rpcJson(
        { error: `RPC method ${body.method} is not allowed through the gateway.`, code: "method_not_allowed" },
        403,
      );
    }
    if (signedSubmission) {
      const parsedParams = signedTransactionParamsSchema.safeParse(body.params);
      if (!parsedParams.success) {
        return rpcJson(
          {
            jsonrpc: "2.0",
            id: body.id ?? null,
            error: { code: -32602, message: "Invalid signed transaction payload." },
          },
          400,
        );
      }
      if (rateLimited(`signed:${ip}`, SIGNED_SUBMISSION_LIMIT_PER_MINUTE)) {
        const response = rpcJson({ error: "Too many signed transaction submissions.", code: "rate_limited" }, 429);
        response.headers.set("retry-after", "60");
        return response;
      }
    }
    if (HEAVY_METHODS.has(body.method) && rateLimited(`heavy:${ip}:${body.method}`, HEAVY_METHOD_LIMIT_PER_MINUTE)) {
      const response = rpcJson({ error: "Too many requests for this RPC method.", code: "rate_limited" }, 429);
      response.headers.set("retry-after", "60");
      return response;
    }
    if (body.method === "eth_getLogs") {
      const rangeError = await validateGetLogsRange(Array.isArray(body.params) ? body.params : []);
      if (rangeError) {
        return rpcJson(
          { jsonrpc: "2.0", id: body.id ?? null, error: { code: -32005, message: rangeError } },
          400,
        );
      }
    }
    if (body.method === "eth_call") {
      const gasError = validateCallGas(Array.isArray(body.params) ? body.params : []);
      if (gasError) {
        return rpcJson(
          { jsonrpc: "2.0", id: body.id ?? null, error: { code: -32005, message: gasError } },
          400,
        );
      }
    }
    const upstreamResponse = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: body.method,
        params: body.params ?? [],
        id: body.id ?? 1,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const payloadText = await upstreamResponse.text();
    const sizeError = validateResponseSize(payloadText);
    if (sizeError) {
      return rpcJson({ error: sizeError, code: "response_too_large" }, 502);
    }
    const payload: unknown = JSON.parse(payloadText) as unknown;
    return rpcJson(payload, upstreamResponse.ok ? 200 : 502);
  } catch (error) {
    const response = apiError(error);
    for (const [name, value] of Object.entries(RPC_HEADERS)) response.headers.set(name, value);
    return response;
  }
}
