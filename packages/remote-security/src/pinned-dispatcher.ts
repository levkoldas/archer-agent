import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import { Pool, ProxyAgent, type Dispatcher } from "undici";
import { getEnv } from "@robinhood-agent/config";
import { RemoteBoundaryError } from "./remote-errors.js";

export type EgressMode =
  | { kind: "direct_pinned" }
  | {
      kind: "verified_proxy";
      policyVersion: string;
      supportsDnsPinning: true;
      blocksPrivateRanges: true;
      blocksRedirectRevalidationBypass: true;
    };

/**
 * Pinned direct-egress dispatcher. DNS resolution already happened through
 * `resolvePinnedAddresses`; this lookup function only replays the validated
 * records onto the socket, closing DNS-rebinding and parser-differential
 * bypasses.
 */
export function pinnedLookup(addresses: readonly string[]): LookupFunction {
  const records = addresses.map((address) => ({ address, family: isIP(address) as 4 | 6 }));
  return (_hostname, options, callback) => {
    const requestedFamily = options.family === 4 || options.family === 6 ? options.family : undefined;
    const eligible = requestedFamily ? records.filter((record) => record.family === requestedFamily) : records;
    if (eligible.length === 0) {
      const error = Object.assign(new Error("No validated address matches the requested family"), {
        code: "ENOTFOUND",
      });
      callback(error, "", 0);
      return;
    }
    if (options.all) callback(null, eligible);
    else callback(null, eligible[0]!.address, eligible[0]!.family);
  };
}

const MAX_ORIGIN_POOLS = 128;
const originPools = new Map<string, Pool>();
let proxyDispatcher: ProxyAgent | undefined;

/** Build (or reuse) the outbound dispatcher for the current egress mode. */
export function requestDispatcher(origin: string, addresses: readonly string[]): Dispatcher {
  const env = getEnv();
  const egress = env.MCP_EGRESS_MODE;
  if (egress === "verified_proxy") {
    const proxyUrl = env.MCP_EGRESS_PROXY_URL;
    if (!proxyUrl) throw new Error("verified_proxy egress mode requires MCP_EGRESS_PROXY_URL");
    proxyDispatcher ??= new ProxyAgent({ uri: proxyUrl, maxOrigins: MAX_ORIGIN_POOLS });
    return proxyDispatcher;
  }
  // Keep sockets scoped to an origin and its currently validated address set.
  const key = `${origin} ${addresses.join(",")}`;
  const cached = originPools.get(key);
  if (cached) {
    originPools.delete(key);
    originPools.set(key, cached);
    return cached;
  }
  if (originPools.size >= MAX_ORIGIN_POOLS) {
    for (const [idleKey, idle] of originPools) {
      if (idle.stats.size > 0) continue;
      originPools.delete(idleKey);
      void idle.close().catch(() => {
        process.emitWarning("Unable to close an idle remote connection pool", { code: "REMOTE_POOL_CLOSE" });
      });
      break;
    }
    if (originPools.size >= MAX_ORIGIN_POOLS) {
      throw new RemoteBoundaryError("remote_server_unavailable", { status: 503 });
    }
  }
  const dispatcher = new Pool(origin, {
    connections: 4,
    pipelining: 1,
    connect: { lookup: pinnedLookup(addresses) },
  });
  originPools.set(key, dispatcher);
  return dispatcher;
}

/**
 * Egress mode contract per the remote-boundary spec. `verified_proxy` is only
 * permitted when the operator has configured a matching policy assertion; the
 * env schema enforces the cross-field requirement at startup.
 */
export function resolveEgressMode(env: {
  MCP_EGRESS_MODE?: string;
  MCP_EGRESS_PROXY_URL?: string | null;
  MCP_EGRESS_PROXY_POLICY_VERSION?: string | null;
}): EgressMode {
  if (env.MCP_EGRESS_MODE !== "verified_proxy") return { kind: "direct_pinned" };
  if (!env.MCP_EGRESS_PROXY_URL || !env.MCP_EGRESS_PROXY_POLICY_VERSION) {
    throw new Error(
      "verified_proxy egress mode requires MCP_EGRESS_PROXY_URL and MCP_EGRESS_PROXY_POLICY_VERSION " +
        "with a source-controlled policy assertion",
    );
  }
  return {
    kind: "verified_proxy",
    policyVersion: env.MCP_EGRESS_PROXY_POLICY_VERSION,
    supportsDnsPinning: true,
    blocksPrivateRanges: true,
    blocksRedirectRevalidationBypass: true,
  };
}
