import { z } from "zod";

/**
 * Protocol-neutral remote-boundary error codes. MCP and A2A adapt these into
 * their own domain errors; nothing outside `packages/remote-security` should
 * see these raw.
 */
export const remoteErrorCodeSchema = z.enum([
  "remote_url_not_allowed",
  "remote_dns_not_allowed",
  "remote_redirect_not_allowed",
  "remote_unauthorized",
  "remote_forbidden",
  "remote_not_found",
  "remote_rate_limited",
  "remote_server_unavailable",
  "remote_response_too_large",
  "remote_request_timed_out",
  "remote_media_type_unsupported",
  "remote_header_not_allowed",
  "remote_body_too_large",
  "remote_invalid_response",
]);

export type RemoteErrorCode = z.infer<typeof remoteErrorCodeSchema>;

const publicMessages: Record<RemoteErrorCode, string> = {
  remote_url_not_allowed: "That remote URL is not allowed.",
  remote_dns_not_allowed: "That remote host resolves to a network address Archer cannot access.",
  remote_redirect_not_allowed: "The remote endpoint attempted an unsafe redirect.",
  remote_unauthorized: "The remote endpoint rejected the credentials.",
  remote_forbidden: "The remote endpoint denied this request.",
  remote_not_found: "The remote endpoint could not be found.",
  remote_rate_limited: "The remote endpoint is rate limiting requests.",
  remote_server_unavailable: "The remote endpoint is unavailable right now.",
  remote_response_too_large: "The remote endpoint returned too much data.",
  remote_request_timed_out: "The remote endpoint took too long to respond.",
  remote_media_type_unsupported: "The remote endpoint returned an unsupported content type.",
  remote_header_not_allowed: "A requested outbound header is not allowed by Archer's header policy.",
  remote_body_too_large: "The outbound request body exceeds Archer's size limit.",
  remote_invalid_response: "The remote endpoint returned an invalid response.",
};

export class RemoteBoundaryError extends Error {
  readonly code: RemoteErrorCode;
  readonly status: number;
  readonly causeSummary: string | undefined;

  constructor(
    code: RemoteErrorCode,
    options: { status?: number; cause?: unknown; detail?: string } = {},
  ) {
    super(publicMessages[code], { cause: options.cause });
    this.name = "RemoteBoundaryError";
    this.code = code;
    this.status = options.status ?? 400;
    this.causeSummary = options.detail?.slice(0, 500);
  }
}

function findBoundaryError(error: unknown, depth = 0): RemoteBoundaryError | undefined {
  if (error instanceof RemoteBoundaryError) return error;
  if (depth >= 5 || !error || typeof error !== "object") return undefined;
  const record = error as Record<string, unknown>;
  return findBoundaryError(record["cause"], depth + 1) ?? findBoundaryError(record["error"], depth + 1);
}

/** Extract the most relevant HTTP status from any error shape. */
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

function isTimeoutError(error: unknown, depth = 0): boolean {
  if (depth >= 5 || !error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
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

/** Classify any thrown value into a bounded remote-boundary error. */
export function classifyRemoteError(
  error: unknown,
  options: { fallback?: RemoteErrorCode } = {},
): RemoteBoundaryError {
  const nested = findBoundaryError(error);
  if (nested) return nested;
  const status = httpStatusFromError(error);
  let code: RemoteErrorCode;
  if (isTimeoutError(error) || status === 408) {
    code = "remote_request_timed_out";
  } else if (status === 401) {
    code = "remote_unauthorized";
  } else if (status === 403) {
    code = "remote_forbidden";
  } else if (status === 404) {
    code = "remote_not_found";
  } else if (status === 429) {
    code = "remote_rate_limited";
  } else if (status !== null && status >= 500 && status <= 599) {
    code = "remote_server_unavailable";
  } else {
    code = options.fallback ?? "remote_server_unavailable";
  }
  return new RemoteBoundaryError(code, {
    status:
      code === "remote_request_timed_out"
        ? 504
        : code === "remote_unauthorized"
          ? 401
          : code === "remote_forbidden"
            ? 403
            : code === "remote_rate_limited"
              ? 429
              : code === "remote_not_found"
                ? 404
                : 502,
    cause: error,
  });
}

export function asRemoteError(error: unknown, fallback: RemoteErrorCode = "remote_server_unavailable"): RemoteBoundaryError {
  return classifyRemoteError(error, { fallback });
}
