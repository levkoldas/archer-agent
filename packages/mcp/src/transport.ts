import { getEnv } from "@robinhood-agent/config";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { MCPTransport, MCPTransportSendOptions } from "@ai-sdk/mcp";
import {
  createGuardedAuthorizationFetch,
  createSameOriginProtocolFetch,
  resolveEgressMode,
  validateUrlForEgress,
} from "@robinhood-agent/remote-security";
import { McpError } from "./errors.js";

type FetchInput = Parameters<typeof fetch>[0];

/**
 * Egress-mode startup contract (C-03): proxy mode must not silently bypass the
 * local DNS-pinned dispatcher. `verified_proxy` requires a configured policy
 * assertion; production startup fails otherwise (env schema enforces the
 * cross-field requirement, this is the runtime double-check).
 */
export function assertEgressContract(): void {
  const env = getEnv();
  const mode = resolveEgressMode({
    MCP_EGRESS_MODE: env.MCP_EGRESS_MODE,
    MCP_EGRESS_PROXY_URL: env.MCP_EGRESS_PROXY_URL ?? null,
    MCP_EGRESS_PROXY_POLICY_VERSION: env.MCP_EGRESS_PROXY_POLICY_VERSION ?? null,
  });
  if (mode.kind === "verified_proxy" && !env.MCP_EGRESS_PROXY_POLICY_VERSION) {
    throw new Error(
      "verified_proxy egress mode requires MCP_EGRESS_PROXY_POLICY_VERSION with a source-controlled policy assertion",
    );
  }
}

/**
 * MCP protocol-plane fetch: endpoint-origin locked, redirects disabled by
 * default, pinned DNS, strict headers and byte limits. Protocol POST/SSE
 * requests must use ONLY this client (C-04).
 */
export function createMcpProtocolFetch(options: {
  endpointOrigin: string;
  allowSameOriginRedirects?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxSseEventBytes?: number;
}): typeof fetch {
  const sameOrigin: Parameters<typeof createSameOriginProtocolFetch>[0] = {
    origin: options.endpointOrigin,
    allowSameOriginRedirects: options.allowSameOriginRedirects ?? 0,
  };
  if (options.timeoutMs !== undefined) sameOrigin.timeoutMs = options.timeoutMs;
  if (options.maxResponseBytes !== undefined) sameOrigin.maxResponseBytes = options.maxResponseBytes;
  if (options.maxSseEventBytes !== undefined) sameOrigin.maxSseEventBytes = options.maxSseEventBytes;
  return createSameOriginProtocolFetch(sameOrigin);
}

/**
 * OAuth/authorization-plane fetch (C-04): permits only specification-defined
 * authorization/resource/issuer endpoints. Each origin is validated
 * independently against the declared set; SSE is never allowed on this plane.
 */
export function createGuardedOAuthFetch(options: {
  allowedOrigins: readonly string[];
  timeoutMs?: number;
  maxResponseBytes?: number;
}): typeof fetch {
  const authOptions: Parameters<typeof createGuardedAuthorizationFetch>[0] = {
    allowedOrigins: options.allowedOrigins,
  };
  if (options.timeoutMs !== undefined) authOptions.timeoutMs = options.timeoutMs;
  if (options.maxResponseBytes !== undefined) authOptions.maxResponseBytes = options.maxResponseBytes;
  return createGuardedAuthorizationFetch(authOptions);
}

export { validateUrlForEgress } from "@robinhood-agent/remote-security";

/**
 * Read the JSON-RPC method from a transport POST body so the finite-request
 * deadline can follow the phase: initialize/discovery use the initialization
 * timeout, ordinary tool calls use the tool timeout. Returns whether the
 * request belongs to the initialization phase so the caller can stop parsing
 * bodies once negotiation completes.
 */
async function requestPhaseTimeout(
  request: Request,
  timeoutMs: number,
  initializationTimeoutMs: number,
): Promise<{ timeoutMs: number; initialization: boolean }> {
  if (request.method === "GET" || request.method === "DELETE" || request.method === "HEAD") {
    return { timeoutMs, initialization: false };
  }
  try {
    const body = await request.clone().text();
    if (!body) return { timeoutMs, initialization: false };
    const parsed = JSON.parse(body) as unknown;
    const message = (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown> | undefined;
    const method = typeof message?.["method"] === "string" ? message["method"] : undefined;
    if (method === "initialize" || method === "notifications/initialized" || method === "tools/list") {
      return { timeoutMs: initializationTimeoutMs, initialization: true };
    }
  } catch {
    // Non-JSON bodies (e.g. OAuth form posts) use the ordinary deadline.
  }
  return { timeoutMs, initialization: false };
}

export type ArcherStreamableHttpTransportOptions = {
  /** The validated MCP endpoint URL (full URL including path). */
  endpoint: string | URL;
  /** The validated endpoint origin every transport request must stay on. */
  endpointOrigin: string;
  /** Number of same-origin redirects allowed (default 0). */
  allowSameOriginRedirects?: number;
  /** Deadline for ordinary finite requests (defaults to MCP_TOOL_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Deadline for initialize/discovery requests (defaults to MCP_INITIALIZATION_TIMEOUT_MS). */
  initializationTimeoutMs?: number;
  /** Response-size cap for finite responses (defaults to MCP_RAW_RESPONSE_MAX_BYTES). */
  maxResponseBytes?: number;
  /** Per-event cap for the persistent inbound SSE channel (defaults to MCP_RAW_RESPONSE_MAX_BYTES). */
  maxSseEventBytes?: number;
  /** Static request headers (bearer/api-key credentials computed by the caller). */
  headers?: Record<string, string>;
  /** OAuth client provider for servers that require resource-bound OAuth. */
  authProvider?: OAuthClientProvider;
};

/**
 * Thin adapter bridging the official MCP SDK's Streamable HTTP transport to
 * the AI SDK MCP client transport contract. The AI SDK owns protocol
 * negotiation; it calls `setProtocolVersion` with the negotiated version and
 * the SDK transport then uses that version for every subsequent request.
 */
class ArcherStreamableHttpTransportAdapter implements MCPTransport {
  readonly #inner: StreamableHTTPClientTransport;
  protocolVersion?: string;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: Parameters<NonNullable<MCPTransport["onmessage"]>>[0]) => void;

  constructor(inner: StreamableHTTPClientTransport) {
    this.#inner = inner;
    const negotiated = inner.protocolVersion;
    if (negotiated !== undefined) this.protocolVersion = negotiated;
    inner.onclose = () => this.onclose?.();
    inner.onerror = (error) => this.onerror?.(error);
    inner.onmessage = (message) => this.onmessage?.(message);
  }

  async start(): Promise<void> {
    return this.#inner.start();
  }

  async send(message: Parameters<MCPTransport["send"]>[0], options?: MCPTransportSendOptions): Promise<void> {
    return this.#inner.send(message, options);
  }

  async close(): Promise<void> {
    return this.#inner.close();
  }

  setProtocolVersion(version: string): void {
    this.#inner.setProtocolVersion(version);
    this.protocolVersion = version;
  }
}

/**
 * Build the official MCP Streamable HTTP client transport wired to Archer's
 * guarded networking. Protocol traffic is origin-locked through
 * `createMcpProtocolFetch`; cross-origin requests are only possible through
 * the separate `createGuardedOAuthFetch` client used by the OAuth provider —
 * never through this transport.
 */
export function createArcherStreamableHttpTransport(
  options: ArcherStreamableHttpTransportOptions,
): MCPTransport {
  const endpoint = new URL(options.endpoint);
  const env = getEnv();
  const timeoutMs = options.timeoutMs ?? env.MCP_TOOL_TIMEOUT_MS;
  const initializationTimeoutMs = options.initializationTimeoutMs ?? env.MCP_INITIALIZATION_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? env.MCP_RAW_RESPONSE_MAX_BYTES;
  const maxSseEventBytes = options.maxSseEventBytes ?? env.MCP_RAW_RESPONSE_MAX_BYTES;

  // Once the initialize/discovery handshake completes, every subsequent
  // protocol POST is a tool call; skip re-reading + re-parsing each body
  // (tool payloads can be hundreds of KB) and use the tool deadline directly.
  let protocolInitialized = false;

  const archerFetch = async (input: FetchInput, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    // Protocol requests are locked to the endpoint origin. Any request that
    // leaves the origin is an OAuth-plane request and must never flow through
    // the protocol transport (C-04).
    const validated = await validateUrlForEgress(request.url);
    if (validated.origin !== options.endpointOrigin) {
      throw new McpError("mcp_redirect_not_allowed", { status: 400 });
    }
    let phaseTimeout = timeoutMs;
    if (!protocolInitialized) {
      const phase = await requestPhaseTimeout(request, timeoutMs, initializationTimeoutMs);
      phaseTimeout = phase.timeoutMs;
      if (phase.initialization) protocolInitialized = true;
    }
    return createMcpProtocolFetch({
      endpointOrigin: options.endpointOrigin,
      allowSameOriginRedirects: options.allowSameOriginRedirects ?? 0,
      timeoutMs: phaseTimeout,
      maxResponseBytes,
      maxSseEventBytes,
    })(request);
  };

  const inner = new StreamableHTTPClientTransport(endpoint, {
    ...(options.authProvider ? { authProvider: options.authProvider } : {}),
    ...(options.headers ? { requestInit: { headers: options.headers } } : {}),
    fetch: archerFetch,
  });
  return new ArcherStreamableHttpTransportAdapter(inner);
}
