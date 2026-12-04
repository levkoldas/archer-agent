import { createHash } from "node:crypto";
import { RemoteBoundaryError } from "./remote-errors.js";

const CREDENTIAL_QUERY_KEY =
  /(?:token|api[-_]?key|apikey|key|credential|authorization|auth|bearer|password|secret|signature|code|state)/i;
const LOCAL_HOST = /(?:^|\.)(?:localhost|local|internal|intranet|home|lan|corp|test)$/i;
const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata.aws.internal", "instance-data.ec2.internal"]);

/** Shared maximum URL length for all remote URL classes. */
const REMOTE_URL_MAX_LENGTH = 2_048;

export function canonicalOrigin(url: URL): string {
  return url.origin;
}

/**
 * Canonical remote endpoint identity. All identity components are nonsecret:
 * query strings and credentials never participate in the identity hash.
 */
export type RemoteEndpointIdentity = {
  url: URL;
  origin: string;
  endpointUrlHash: string;
  pathHash: string;
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function endpointPathHash(url: URL): string {
  return sha256(`${url.pathname}${url.search}`);
}

export function endpointUrlHash(url: URL): string {
  return sha256(url.href);
}

/**
 * Canonicalize and validate a remote URL for a given egress policy.
 *
 * @param value raw URL input
 * @param policy https-only enforcement; loopback binding is enforced by the
 *   caller (address policy), this only enforces scheme/credentials/query rules.
 * @param allowQuery credential-bearing query keys are rejected unless the
 *   caller explicitly opts in (never used for protocol endpoints).
 */
export function canonicalizeRemoteUrl(
  value: string | URL,
  options: { requireHttps?: boolean; allowQuery?: boolean } = {},
): RemoteEndpointIdentity {
  const raw = value.toString();
  if (raw.length > REMOTE_URL_MAX_LENGTH) throw new RemoteBoundaryError("remote_url_not_allowed");
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    throw new RemoteBoundaryError("remote_url_not_allowed", { cause: error });
  }
  if (options.requireHttps !== false && url.protocol !== "https:") {
    throw new RemoteBoundaryError("remote_url_not_allowed");
  }
  if (!["https:", "http:"].includes(url.protocol)) throw new RemoteBoundaryError("remote_url_not_allowed");
  if (url.username || url.password || url.hash) throw new RemoteBoundaryError("remote_url_not_allowed");
  if (!options.allowQuery) {
    for (const key of url.searchParams.keys()) {
      if (CREDENTIAL_QUERY_KEY.test(key)) throw new RemoteBoundaryError("remote_url_not_allowed");
    }
  }
  return {
    url,
    origin: canonicalOrigin(url),
    endpointUrlHash: endpointUrlHash(url),
    pathHash: endpointPathHash(url),
  };
}

export function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (normalized.endsWith(".")) return true;
  return LOCAL_HOST.test(normalized) || METADATA_HOSTS.has(normalized);
}
