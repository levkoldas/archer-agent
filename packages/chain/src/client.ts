/**
 * RPC client tiers (§5.1): primary managed RPC for ordinary reads/mutations,
 * a real WebSocket client for live subscriptions, and archive RPC for
 * historical workloads. WebSockets and archives are conveniences — durable
 * truth remains worker polling/reconciliation.
 *
 * Clients are cached by their full RPC configuration, never by chain id
 * alone: a client built for a static/metadata network with an empty primary
 * URL can never be returned for the operator-configured network of the same
 * chain id.
 */
import {
  createPublicClient,
  fallback,
  http,
  webSocket,
  type PublicClient,
} from "viem";
import { createLogger } from "@robinhood-agent/logging";
import type { ChainNetwork } from "./networks.js";

const log = createLogger({ component: "chain-client" });

export type ChainClients = {
  network: ChainNetwork;
  /** Primary public client (reads, simulation, gas, receipts). */
  public: PublicClient;
  /** Archive public client when configured; falls back to the primary client. */
  archive: PublicClient;
  /**
   * Real WebSocket public client for live subscriptions (watchBlocks,
   * watchEvent, live receipts, contract event subscriptions) when the
   * network exposes a websocket URL. Worker reconciliation stays on HTTP.
   */
  realtime?: PublicClient;
};

/**
 * Cache key: the full RPC configuration (chain id + primary + archive + ws +
 * fallback). Identical configurations share a client; differing
 * configurations of the same chain id never collide.
 */
function cacheKeyFor(network: ChainNetwork): string {
  return [
    network.id,
    network.rpcUrls.primary,
    network.rpcUrls.archive ?? "",
    network.rpcUrls.websocket ?? "",
    network.rpcUrls.publicFallback ?? "",
  ].join("|");
}

function requireRpcUrl(network: ChainNetwork): string {
  const rpcUrl = network.rpcUrls.primary || network.rpcUrls.publicFallback;
  if (!rpcUrl) {
    throw new Error(
      `No RPC URL configured for ${network.name} (chain ${network.id}); ` +
        "configure the operator RPC or explicitly enable its public fallback before performing chain operations",
    );
  }
  return rpcUrl;
}

function publicClientFor(network: ChainNetwork): PublicClient {
  const primary = requireRpcUrl(network);
  const urls: string[] = [primary];
  if (network.rpcUrls.publicFallback && network.rpcUrls.publicFallback !== primary) {
    urls.push(network.rpcUrls.publicFallback);
  }
  // JSON-RPC batching collapses concurrent reads (Promise.all over
  // readContract/readContractMulti/balanceOf calls) into one POST per 16ms
  // window instead of one round trip per call. Only applied to single-URL
  // transports: viem's `fallback` transport does not support batching.
  const transport =
    urls.length > 1
      ? fallback(urls.map((url) => http(url, { retryCount: 2 })))
      : http(primary, { retryCount: 2, batch: { batchSize: 100, wait: 16 } });
  return createPublicClient({ chain: network.viemChain, transport });
}

function archiveClientFor(network: ChainNetwork): PublicClient {
  if (!network.rpcUrls.archive) return publicClientFor(network);
  return createPublicClient({
    chain: network.viemChain,
    transport: http(network.rpcUrls.archive, {
      retryCount: 2,
      batch: { batchSize: 100, wait: 16 },
    }),
  });
}

function realtimeClientFor(network: ChainNetwork): PublicClient | undefined {
  const ws = network.rpcUrls.websocket;
  if (!ws) return undefined;
  if (ws.startsWith("http://") || ws.startsWith("https://")) {
    log.warn({ chainId: network.id, ws }, "websocket RPC URL is not a ws(s):// URL; ignoring it");
    return undefined;
  }
  return createPublicClient({
    chain: network.viemChain,
    transport: webSocket(ws, { retryCount: 2 }),
  });
}

/**
 * Get (and lazily build) the tiered clients for a network. Clients are cached
 * per full RPC configuration for the process lifetime.
 */
export function getChainClients(network: ChainNetwork): ChainClients {
  const key = cacheKeyFor(network);
  const existing = cache.get(key);
  if (existing) return existing;
  const realtime = realtimeClientFor(network);
  const clients: ChainClients = {
    network,
    public: publicClientFor(network),
    archive: archiveClientFor(network),
    ...(realtime ? { realtime } : {}),
  };
  cache.set(key, clients);
  return clients;
}

const cache = new Map<string, ChainClients>();

/** Resolve the current chain id from the primary client (self-health check). */
export async function checkChainConnection(network: ChainNetwork): Promise<{ ok: boolean; chainId?: number }> {
  try {
    const client = getChainClients(network);
    const chainId = await client.public.getChainId();
    return { ok: chainId === network.id, chainId };
  } catch (error) {
    log.warn({ err: error, chainId: network.id }, "chain RPC health check failed");
    return { ok: false };
  }
}
