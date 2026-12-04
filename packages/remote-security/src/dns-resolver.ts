import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getEnv } from "@robinhood-agent/config";
import { validateAddressSet } from "./address-policy.js";
import { RemoteBoundaryError } from "./remote-errors.js";
import { isLocalHostname } from "./url-identity.js";

const DNS_CACHE_TTL_MS = 60_000;
const MAX_CACHED_HOSTS = 512;
const MAX_PENDING_HOSTS = 64;
const dnsCache = new Map<string, { addresses: readonly string[]; expiresAt: number }>();
const lookups = new Map<string, Promise<readonly string[]>>();

function normalizeHostname(hostname: string) {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

export async function resolvePinnedAddresses(hostname: string): Promise<readonly string[]> {
  const normalized = normalizeHostname(hostname);
  if (!normalized.includes(".") || isIP(normalized) !== 0 || isLocalHostname(normalized)) {
    throw new RemoteBoundaryError("remote_dns_not_allowed");
  }
  const cached = dnsCache.get(normalized);
  if (cached) {
    dnsCache.delete(normalized);
    if (performance.now() < cached.expiresAt) {
      dnsCache.set(normalized, cached);
      return cached.addresses;
    }
  }
  const pending = lookups.get(normalized);
  if (pending) return pending;
  if (lookups.size >= MAX_PENDING_HOSTS) {
    throw new RemoteBoundaryError("remote_server_unavailable", { status: 503 });
  }

  const timeoutMs = getEnv().MCP_INITIALIZATION_TIMEOUT_MS;
  const lookupResult = lookup(normalized, { all: true, order: "verbatim" });
  const result = boundedLookup(normalized, lookupResult, timeoutMs);
  lookups.set(normalized, result);
  // A caller can time out, but the OS lookup cannot be cancelled. Retain its
  // slot and coalesce callers until the physical operation actually settles.
  void Promise.allSettled([lookupResult, result]).then(() => lookups.delete(normalized));
  return result;
}

async function boundedLookup(hostname: string, lookupResult: Promise<Array<{ address: string }>>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let addresses: string[];
  try {
    const records = await Promise.race([
      lookupResult,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new RemoteBoundaryError("remote_request_timed_out", { status: 504 })), timeoutMs).unref();
      }),
    ]);
    addresses = records.map(({ address }) => address);
  } catch (error) {
    if (error instanceof RemoteBoundaryError) throw error;
    throw new RemoteBoundaryError("remote_server_unavailable", { status: 502, cause: error });
  } finally {
    clearTimeout(timer);
  }
  try {
    validateAddressSet(addresses);
  } catch (error) {
    throw new RemoteBoundaryError("remote_dns_not_allowed", { cause: error });
  }
  if (dnsCache.size >= MAX_CACHED_HOSTS) {
    const oldest = dnsCache.keys().next();
    if (!oldest.done) dnsCache.delete(oldest.value);
  }
  const validated = Object.freeze(addresses);
  dnsCache.set(hostname, { addresses: validated, expiresAt: performance.now() + DNS_CACHE_TTL_MS });
  return validated;
}

/** Drop a cached resolution (called after connection failures so the next
 * request re-resolves and picks up any record-set change). */
export function invalidatePinnedAddresses(hostname: string): void {
  dnsCache.delete(normalizeHostname(hostname));
}

/** Validate the complete address set of a DNS response (used by verified proxy
 *  contract checks and any non-lookup pin path). */
export { validateAddressSet };
