import { addAbortListener } from "node:events";
import { getEnv } from "@robinhood-agent/config";
import type { Dispatcher } from "undici";
import { RemoteBoundaryError, asRemoteError } from "./remote-errors.js";
import { isRedirectStatus } from "./redirect-policy.js";
import { canonicalizeRemoteUrl, type RemoteEndpointIdentity } from "./url-identity.js";
import { invalidatePinnedAddresses, resolvePinnedAddresses } from "./dns-resolver.js";
import { requestDispatcher } from "./pinned-dispatcher.js";

export type ValidatedEgressUrl = RemoteEndpointIdentity & { addresses: readonly string[] };

/** Canonicalize and DNS-validate a URL for direct egress (no origin lock). */
export async function validateUrlForEgress(value: string | URL): Promise<ValidatedEgressUrl> {
  const identity = canonicalizeRemoteUrl(value);
  const addresses = await resolvePinnedAddresses(identity.url.hostname);
  return { ...identity, addresses };
}

/** Canonicalize + resolve + enforce that the URL stays on the expected origin. */
export async function validateRemoteOrigin(value: string | URL, expectedOrigin: string): Promise<ValidatedEgressUrl | undefined> {
  const identity = canonicalizeRemoteUrl(value);
  if (identity.origin !== expectedOrigin) return undefined;
  return { ...identity, addresses: await resolvePinnedAddresses(identity.url.hostname) };
}

export type GuardedFetchOptions = {
  /** The validated origin every protocol request must stay on. */
  origin: string;
  /** Same-origin redirect budget (default 0 = deny). */
  allowSameOriginRedirects?: number;
  /** Absolute deadline for finite requests (defaults to MCP_INITIALIZATION_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Response-size cap for finite responses (defaults to MCP_RAW_RESPONSE_MAX_BYTES). */
  maxResponseBytes?: number;
  /** Per-event cap for a persistent SSE channel (defaults to MCP_RAW_RESPONSE_MAX_BYTES). */
  maxSseEventBytes?: number;
  /** Persistent SSE: no absolute deadline and no cumulative byte cap. */
  sse?: boolean;
  /** Explicit dispatcher (verified proxy or custom). */
  dispatcher?: Dispatcher;
};

/** Cancellation belongs to this response, not to the shared socket pool. */
function guardedStream(body: ReadableStream<Uint8Array>, count: (chunk: Uint8Array) => void) {
  const reader = body.getReader();
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (cancelled) return;
        if (result.done) {
          reader.releaseLock();
          controller.close();
          return;
        }
        count(result.value);
        controller.enqueue(result.value);
      } catch (cause) {
        const error = asRemoteError(cause);
        // Preserve the original error when the source is already broken.
        await reader.cancel(error).catch(() => undefined);
        reader.releaseLock();
        controller.error(error);
      }
    },
    async cancel(reason) {
      cancelled = true;
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    },
  });
}

function guardedBody(body: ReadableStream<Uint8Array>, maxBytes: number) {
  let seen = 0;
  return guardedStream(body, (chunk) => {
    seen += chunk.byteLength;
    if (seen > maxBytes) throw new RemoteBoundaryError("remote_response_too_large", { status: 502 });
  });
}

/** Per-event size guard for a persistent SSE channel (see MCP transport). */
function guardedSseBody(body: ReadableStream<Uint8Array>, maxEventBytes: number) {
  let eventBytes = 0;
  const ring = new Uint8Array(4);
  let ringLength = 0;
  return guardedStream(body, (chunk) => {
    for (const byte of chunk) {
      ring[ringLength++ % 4] = byte;
      const end = ringLength >= 2 && ring[(ringLength - 2) % 4] === 0x0a && ring[(ringLength - 1) % 4] === 0x0a
        || ringLength >= 4 && ring[(ringLength - 4) % 4] === 0x0d && ring[(ringLength - 3) % 4] === 0x0a
          && ring[(ringLength - 2) % 4] === 0x0d && ring[(ringLength - 1) % 4] === 0x0a;
      if (end) eventBytes = 0;
      else if (++eventBytes > maxEventBytes) throw new RemoteBoundaryError("remote_response_too_large", { status: 502 });
    }
  });
}

async function fetchPinnedRaw(request: Request, signal: AbortSignal, dispatcher: Dispatcher): Promise<Response> {
  const init: RequestInit = { redirect: "manual", signal };
  // Node's bundled dispatcher declaration can differ from workspace Undici.
  Object.assign(init, { dispatcher });
  try {
    return await fetch(request, init);
  } catch (cause) {
    // Undici closes failed sockets itself. Refresh DNS after a network failure
    // without destroying the pool or aborting unrelated requests using it.
    if (!signal.aborted) invalidatePinnedAddresses(new URL(request.url).hostname);
    throw asRemoteError(cause);
  }
}

async function resolveWhileActive(url: string, origin: string, signal: AbortSignal) {
  try {
    signal.throwIfAborted();
    const aborted = Promise.withResolvers<never>();
    const listener = addAbortListener(signal, () => aborted.reject(signal.reason));
    try {
      return await Promise.race([validateRemoteOrigin(url, origin), aborted.promise]);
    } finally {
      listener[Symbol.dispose]();
    }
  } catch (error) {
    throw asRemoteError(error);
  }
}

export async function guardedFetchCore(request: Request, options: GuardedFetchOptions): Promise<Response> {
  const env = getEnv();
  const signal = options.sse ? request.signal : AbortSignal.any([
    request.signal, AbortSignal.timeout(options.timeoutMs ?? env.MCP_INITIALIZATION_TIMEOUT_MS),
  ]);
  let current = request;
  let redirects = 0;
  const maxRedirects = options.allowSameOriginRedirects ?? 0;
  while (true) {
    let replay: Request | undefined;
    let response: Response;
    try {
      const validated = await resolveWhileActive(current.url, options.origin, signal);
      if (!validated) throw new RemoteBoundaryError("remote_redirect_not_allowed");
      const dispatcher = options.dispatcher ?? requestDispatcher(validated.origin, validated.addresses);
      if (current.body && redirects < maxRedirects) replay = current.clone();
      response = await fetchPinnedRaw(current, signal, dispatcher);
    } catch (error) {
      void (replay ?? current).body?.cancel().catch(() => undefined);
      throw error;
    }
    if (!isRedirectStatus(response.status)) {
      void replay?.body?.cancel().catch(() => undefined);
      const body = !response.body ? null : options.sse
        ? guardedSseBody(response.body, options.maxSseEventBytes ?? env.MCP_RAW_RESPONSE_MAX_BYTES)
        : guardedBody(response.body, options.maxResponseBytes ?? env.MCP_RAW_RESPONSE_MAX_BYTES);
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
    const location = response.headers.get("location");
    const allowedMethod = response.status === 307 || response.status === 308 || current.method === "GET" || current.method === "HEAD";
    // Discard the redirect body even when its next URL is rejected.
    await response.body?.cancel().catch(() => undefined);
    if (!location || redirects >= maxRedirects || !allowedMethod) {
      void replay?.body?.cancel().catch(() => undefined);
      throw new RemoteBoundaryError("remote_redirect_not_allowed");
    }
    try {
      const next = canonicalizeRemoteUrl(new URL(location, current.url));
      if (next.origin !== options.origin) throw new RemoteBoundaryError("remote_redirect_not_allowed");
      current = new Request(next.url, replay ?? current);
    } catch (cause) {
      void replay?.body?.cancel().catch(() => undefined);
      if (cause instanceof RemoteBoundaryError) throw cause;
      throw new RemoteBoundaryError("remote_redirect_not_allowed", { cause });
    }
    redirects += 1;
  }
}

/** Build a fetch with the given guard options. */
export function createGuardedFetch(options: GuardedFetchOptions): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    return guardedFetchCore(request, options);
  };
}

/**
 * Same-origin protocol fetch: endpoint-origin locked, redirects disabled by
 * default, pinned DNS, strict headers and byte limits. MCP/A2A protocol
 * requests must use only this client.
 */
export function createSameOriginProtocolFetch(identity: {
  origin: string;
  allowSameOriginRedirects?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxSseEventBytes?: number;
}): typeof fetch {
  return createGuardedFetch({
    origin: identity.origin,
    allowSameOriginRedirects: identity.allowSameOriginRedirects ?? 0,
    ...(identity.timeoutMs !== undefined ? { timeoutMs: identity.timeoutMs } : {}),
    ...(identity.maxResponseBytes !== undefined ? { maxResponseBytes: identity.maxResponseBytes } : {}),
    ...(identity.maxSseEventBytes !== undefined ? { maxSseEventBytes: identity.maxSseEventBytes } : {}),
  });
}

/**
 * Guarded authorization fetch: permits only specification-defined
 * authorization/resource/issuer endpoints declared in the policy. Each origin
 * is validated independently against the allowlist and an explicit redirect
 * policy applies.
 */
export function createGuardedAuthorizationFetch(policy: {
  allowedOrigins: readonly string[];
  timeoutMs?: number;
  maxResponseBytes?: number;
}): typeof fetch {
  const allowed = new Set(policy.allowedOrigins);
  return async (input, init) => {
    const request = new Request(input, init);
    const { origin } = canonicalizeRemoteUrl(request.url);
    if (!allowed.has(origin)) throw new RemoteBoundaryError("remote_redirect_not_allowed");
    return guardedFetchCore(request, {
      origin,
      allowSameOriginRedirects: 0,
      ...(policy.timeoutMs !== undefined ? { timeoutMs: policy.timeoutMs } : {}),
      ...(policy.maxResponseBytes !== undefined ? { maxResponseBytes: policy.maxResponseBytes } : {}),
    });
  };
}
