import { InsufficientScopeError, SdkError, SdkErrorCode, UnauthorizedError, UnsupportedProtocolVersionError } from "@modelcontextprotocol/client";
import { RemoteBoundaryError, type RemoteErrorCode } from "@robinhood-agent/remote-security";
import { z } from "zod";

export const mcpErrorPhaseSchema = z.enum([
  "oauth_metadata",
  "oauth_exchange",
  "token_refresh",
  "initialize",
  "initialized",
  "tool_discovery",
  "tool_review",
  "tool_execution",
  "transport",
]);
export type McpErrorPhase = z.infer<typeof mcpErrorPhaseSchema>;

export const mcpErrorCodeSchema = z.enum([
  "mcp_url_not_allowed",
  "mcp_dns_not_allowed",
  "mcp_redirect_not_allowed",
  "mcp_auth_required",
  "mcp_oauth_failed",
  "mcp_server_unavailable",
  "mcp_protocol_unsupported",
  "mcp_tool_schema_invalid",
  "mcp_tool_changed",
  "mcp_tool_not_approved",
  "mcp_discovery_required",
  "mcp_tool_discovery_failed",
  "mcp_no_eligible_tools",
  "mcp_endpoint_not_found",
  "mcp_rate_limited",
  "mcp_operation_in_progress",
  "mcp_connection_limit",
  "mcp_enabled_limit",
  "mcp_tool_limit",
  "mcp_duplicate_connection",
  "mcp_response_too_large",
  "mcp_request_timed_out",
  "mcp_concurrency_limit",
  "mcp_circuit_open",
  "mcp_credential_expired",
]);

type McpErrorCode = z.infer<typeof mcpErrorCodeSchema>;

const publicMessages: Record<McpErrorCode, string> = {
  mcp_url_not_allowed: "That endpoint URL is not allowed.",
  mcp_dns_not_allowed: "That endpoint resolves to a network address Archer cannot access.",
  mcp_redirect_not_allowed: "The endpoint attempted an unsafe redirect.",
  mcp_auth_required: "This connection needs credentials.",
  mcp_oauth_failed: "Authorization could not be completed. Try reconnecting from Connections.",
  mcp_server_unavailable: "The connected service is unavailable right now.",
  mcp_protocol_unsupported: "The endpoint does not support the required MCP Streamable HTTP protocol.",
  mcp_tool_schema_invalid: "A connected tool has an invalid schema.",
  mcp_tool_changed: "A connected tool changed and must be reviewed again.",
  mcp_tool_not_approved: "Approve at least one eligible read tool before enabling this connection.",
  mcp_discovery_required: "Archer has not discovered this connection's tools yet. Discover tools before enabling it.",
  mcp_tool_discovery_failed: "Archer could not discover this connection's tools.",
  mcp_no_eligible_tools: "The connected service did not expose any read tools Archer can use.",
  mcp_endpoint_not_found: "The connected service endpoint could not be found.",
  mcp_rate_limited: "The connected service is rate limiting requests. Try again shortly.",
  mcp_operation_in_progress: "Another maintenance operation is already running for this connection.",
  mcp_connection_limit: "You have reached the saved connection limit.",
  mcp_enabled_limit: "You have reached the enabled connection limit.",
  mcp_tool_limit: "This connection exceeds Archer's tool limit.",
  mcp_duplicate_connection: "This connection already exists.",
  mcp_response_too_large: "The connected service returned too much data.",
  mcp_request_timed_out: "The connected service took too long to respond.",
  mcp_concurrency_limit: "This connection is at its concurrent-call limit. Try again shortly.",
  mcp_circuit_open: "This connection is temporarily unavailable after repeated failures. Try again later.",
  mcp_credential_expired: "The credentials for this connection have expired and must be renewed.",
};

export class McpError extends Error {
  readonly code: McpErrorCode;
  readonly status: number;
  readonly causeSummary: string | undefined;
  readonly phase: McpErrorPhase | null;
  readonly httpStatus: number | null;

  constructor(
    code: McpErrorCode,
    options: {
      status?: number;
      cause?: unknown;
      detail?: string;
      phase?: McpErrorPhase | null;
      httpStatus?: number | null;
    } = {},
  ) {
    super(publicMessages[code], { cause: options.cause });
    this.name = "McpError";
    this.code = code;
    this.status = options.status ?? 400;
    this.causeSummary = options.detail?.slice(0, 500);
    this.phase = options.phase ?? null;
    this.httpStatus = options.httpStatus ?? null;
  }
}

function findCause<T>(error: unknown, match: (candidate: object) => T | undefined, depth = 0): T | undefined {
  if (depth >= 6 || !error || typeof error !== "object") return undefined;
  const record = error as Record<string, unknown>;
  const direct = match(error) ?? findCause(record["cause"], match, depth + 1) ?? findCause(record["error"], match, depth + 1);
  if (direct !== undefined) return direct;
  if (Array.isArray(record["errors"])) {
    for (const nested of record["errors"]) {
      const found = findCause(nested, match, depth + 1);
      if (found !== undefined) return found;
    }
  }
}

const boundaryCodes: Partial<Record<RemoteErrorCode, McpErrorCode>> = {
  remote_url_not_allowed: "mcp_url_not_allowed",
  remote_dns_not_allowed: "mcp_dns_not_allowed",
  remote_redirect_not_allowed: "mcp_redirect_not_allowed",
  remote_response_too_large: "mcp_response_too_large",
  remote_request_timed_out: "mcp_request_timed_out",
};

function isTimeoutError(error: unknown, depth = 0): boolean {
  if (depth >= 5 || !error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) return true;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return true;
  if (
    typeof record["code"] === "string" &&
    /(?:ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT)/i.test(record["code"])
  ) {
    return true;
  }
  return (
    isTimeoutError(record["cause"], depth + 1) ||
    isTimeoutError(record["error"], depth + 1) ||
    (Array.isArray(record["errors"]) && record["errors"].some((nested) => isTimeoutError(nested, depth + 1)))
  );
}

/** True when the failure indicates MCP protocol/negotiation problems rather
 * than transport or server availability problems. */
function isProtocolFailure(error: unknown, depth = 0): boolean {
  if (depth >= 4 || !error || typeof error !== "object") return false;
  if (error instanceof Error) {
    const message = error.message;
    if (/protocol|initialize|json-rpc|jsonrpc|unsupported version|invalid .*result/i.test(message)) return true;
  }
  const record = error as Record<string, unknown>;
  return (
    isProtocolFailure(record["cause"], depth + 1) ||
    isProtocolFailure(record["error"], depth + 1) ||
    (Array.isArray(record["errors"]) && record["errors"].some((nested) => isProtocolFailure(nested, depth + 1)))
  );
}

/** Extract the most relevant HTTP status from any shape of error. */
export function httpStatusFromError(error: unknown, depth = 0): number | null {
  if (depth >= 6 || !error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  if (typeof record["status"] === "number" && record["status"] >= 100 && record["status"] <= 599) {
    return record["status"];
  }
  if (typeof record["statusCode"] === "number" && record["statusCode"] >= 100 && record["statusCode"] <= 599) {
    return record["statusCode"];
  }
  if (record["response"] && typeof record["response"] === "object") {
    const response = record["response"] as Record<string, unknown>;
    if (typeof response["status"] === "number" && response["status"] >= 100 && response["status"] <= 599) {
      return response["status"];
    }
  }
  return (
    httpStatusFromError(record["cause"], depth + 1) ??
    httpStatusFromError(record["error"], depth + 1) ??
    (Array.isArray(record["errors"])
      ? record["errors"].map((nested) => httpStatusFromError(nested, depth + 1)).find((value) => value !== null) ?? null
      : null)
  );
}

/** Classify a failure from both its exception shape and any HTTP status. */
export function classifyMcpError(
  error: unknown,
  options: { phase?: McpErrorPhase; fallback?: McpErrorCode } = {},
): McpError {
  const nested = findCause(error, (candidate) => candidate instanceof McpError ? candidate : undefined);
  if (nested) return nested;
  const boundary = findCause(error, (candidate) => candidate instanceof RemoteBoundaryError ? candidate : undefined);
  const boundaryCode = boundary && boundaryCodes[boundary.code];
  if (boundary && boundaryCode) {
    return new McpError(boundaryCode, { status: boundary.status, phase: options.phase ?? null, cause: error });
  }
  const status = httpStatusFromError(error) ?? findCause(error, (candidate) =>
    candidate instanceof InsufficientScopeError ? 403 : candidate instanceof UnauthorizedError ? 401 : undefined,
  ) ?? null;
  // A tools/list failure after a successful initialize is a discovery failure;
  // anything else without a more specific signal defaults to server unavailability.
  const defaultFallback: McpErrorCode =
    options.phase === "tool_discovery" ? "mcp_tool_discovery_failed" : "mcp_server_unavailable";
  let code: McpErrorCode;
  if (isTimeoutError(error) || status === 408) {
    code = "mcp_request_timed_out";
  } else if (status === 401 || status === 403) {
    code = "mcp_auth_required";
  } else if (status === 404) {
    code = "mcp_endpoint_not_found";
  } else if (status === 429) {
    code = "mcp_rate_limited";
  } else if (status !== null && status >= 500 && status <= 599) {
    code = "mcp_server_unavailable";
  } else if (
    options.phase === "initialize" && findCause(error, (candidate) => {
      if (candidate instanceof SdkError) {
        if (candidate.code === SdkErrorCode.InvalidResult || candidate.code === SdkErrorCode.ClientHttpUnexpectedContent) {
          return true;
        }
      }
      if (candidate instanceof UnsupportedProtocolVersionError) return true;
      // The installed SDK still uses a plain Error for a rejected legacy initialize version.
      if (candidate instanceof Error && /^Server's protocol version is not supported:/.test(candidate.message)) return true;
    })
  ) {
    code = "mcp_protocol_unsupported";
  } else if (options.fallback === "mcp_protocol_unsupported" && isProtocolFailure(error)) {
    code = "mcp_protocol_unsupported";
  } else {
    code = options.fallback === "mcp_protocol_unsupported" ? defaultFallback : options.fallback ?? defaultFallback;
  }
  return new McpError(code, {
    status:
      code === "mcp_request_timed_out"
        ? 504
        : code === "mcp_auth_required"
          ? 401
          : code === "mcp_rate_limited"
            ? 429
            : code === "mcp_endpoint_not_found"
              ? 404
              : 502,
    cause: error,
    phase: options.phase ?? null,
    httpStatus: status,
  });
}

export function asMcpError(error: unknown, fallback: McpErrorCode = "mcp_server_unavailable"): McpError {
  return classifyMcpError(error, { fallback });
}
