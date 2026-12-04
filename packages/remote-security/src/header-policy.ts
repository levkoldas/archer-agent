import { RemoteBoundaryError } from "./remote-errors.js";

/**
 * Outbound header policy. All outbound requests are built from a fresh
 * allowlisted object; inbound request headers are never forwarded wholesale.
 * Credential header names must pass the safe pattern and must not collide with
 * protocol-reserved or hop-by-hop headers.
 */

const CREDENTIAL_HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const BLOCKED_HEADERS = new Set([
  "cookie",
  "set-cookie",
  "host",
  "connection",
  "upgrade",
  "transfer-encoding",
  "proxy-authorization",
  "proxy-authenticate",
  "proxy-connection",
  "keep-alive",
  "te",
  "trailer",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "via",
  "origin",
  "referer",
  "referrer",
  "content-length",
]);

const CREDENTIAL_BLOCKED_PREFIXES = ["sec-", "proxy-", "x-forwarded-", "x-real-"];

/** True when the header may be sent as an application-owned outbound header. */
export function isAllowedOutboundHeader(name: string): boolean {
  const lower = name.toLowerCase();
  if (BLOCKED_HEADERS.has(lower)) return false;
  for (const prefix of CREDENTIAL_BLOCKED_PREFIXES) {
    if (lower.startsWith(prefix)) return false;
  }
  return CREDENTIAL_HEADER_NAME.test(name);
}

/** Validate a user/connection-supplied credential header name. */
export function validateCredentialHeaderName(name: string): string {
  if (!isAllowedOutboundHeader(name) || name.toLowerCase() === "authorization") {
    throw new RemoteBoundaryError("remote_header_not_allowed");
  }
  return name;
}

/** Normalize the header name to its lower-case canonical form. */
export function normalizeHeaderName(name: string): string {
  return name.toLowerCase();
}

export type SafeHeaderBag = Record<string, string>;

/** Build the final outbound headers from allowlisted values only. */
export function buildOutboundHeaders(
  values: Record<string, string>,
  options: { allowAuthorization?: boolean } = {},
): SafeHeaderBag {
  const result: SafeHeaderBag = {};
  for (const [name, value] of Object.entries(values)) {
    const lower = name.toLowerCase();
    if (lower === "authorization") {
      if (!options.allowAuthorization) throw new RemoteBoundaryError("remote_header_not_allowed");
      result[lower] = value;
      continue;
    }
    if (!isAllowedOutboundHeader(name)) throw new RemoteBoundaryError("remote_header_not_allowed");
    result[lower] = value;
  }
  return result;
}
