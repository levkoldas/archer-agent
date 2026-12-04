/**
 * Canonical Robinhood Chain network descriptor (§3, §5). Robinhood Chain is
 * an Arbitrum Nitro L2: mainnet 4663 over Ethereum.
 *
 * `ROBINHOOD_CHAIN_MAINNET_NETWORK` is static *metadata* (identity only —
 * deliberately no RPC URLs). Runtime code must use the configured builders:
 *  - `robinhoodChainNetwork()` — operator-configured L2 (Alchemy recommended)
 *  - `robinhoodChainParentNetwork()` — Ethereum mainnet parent
 *  - `networkForChainId()` — configured resolution for reconciliation
 *  - `getRobinhoodChainClients()` / `getEthereumClients()` — named factories
 *
 * The public Robinhood RPC is the built-in fallback for the configured primary.
 */
import { robinhood } from "viem/chains";
import { getEnv } from "@robinhood-agent/config";
import { getChainClients, type ChainClients } from "@robinhood-agent/chain/client";
import {
  ETHEREUM_MAINNET,
  viemChainFromNetwork,
  type ChainMetadata,
  type ChainNetwork,
} from "@robinhood-agent/chain/networks";
import { ROBINHOOD_CHAIN_PUBLIC_RPC_MAINNET } from "@robinhood-agent/config";

/** Static Robinhood Chain mainnet metadata (no RPC — not directly usable). */
export const ROBINHOOD_CHAIN_MAINNET_NETWORK: ChainMetadata = {
  id: robinhood.id,
  parentChainId: 1,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  explorerUrl: "https://robinhoodchain.blockscout.com",
  viemChain: robinhood,
};

/** Build the configured Robinhood Chain network from operator env (§43). */
export function robinhoodChainNetwork(): ChainNetwork {
  const env = getEnv();
  const base = ROBINHOOD_CHAIN_MAINNET_NETWORK;
  const primaryRpc = env.ROBINHOOD_CHAIN_RPC_URL ?? "";
  return {
    ...base,
    rpcUrls: {
      primary: primaryRpc,
      ...(env.ROBINHOOD_CHAIN_WS_URL ? { websocket: env.ROBINHOOD_CHAIN_WS_URL } : {}),
      ...(env.ROBINHOOD_CHAIN_ARCHIVE_RPC_URL ? { archive: env.ROBINHOOD_CHAIN_ARCHIVE_RPC_URL } : {}),
      publicFallback: ROBINHOOD_CHAIN_PUBLIC_RPC_MAINNET,
    },
    viemChain: viemChainFromNetwork(base.viemChain, {
      ...(primaryRpc ? { primaryRpc } : {}),
      ...(env.ROBINHOOD_CHAIN_WS_URL ? { websocketRpc: env.ROBINHOOD_CHAIN_WS_URL } : {}),
      publicFallbackRpc: ROBINHOOD_CHAIN_PUBLIC_RPC_MAINNET,
    }),
  };
}

/** Ethereum mainnet parent network of the Robinhood Chain deployment. */
export function robinhoodChainParentNetwork(): ChainNetwork {
  const env = getEnv();
  return {
    ...ETHEREUM_MAINNET,
    rpcUrls: {
      primary: env.ETHEREUM_RPC_URL ?? "",
      ...(env.ETHEREUM_WS_URL ? { websocket: env.ETHEREUM_WS_URL } : {}),
    },
    viemChain: viemChainFromNetwork(ETHEREUM_MAINNET.viemChain, {
      ...(env.ETHEREUM_RPC_URL ? { primaryRpc: env.ETHEREUM_RPC_URL } : {}),
      ...(env.ETHEREUM_WS_URL ? { websocketRpc: env.ETHEREUM_WS_URL } : {}),
    }),
  };
}

/**
 * Resolve the *configured* network for a chain id. This is what bridge and
 * transaction reconciliation use — never a static metadata descriptor with
 * an empty primary RPC. Returns null for unknown chains.
 */
export function networkForChainId(chainId: number): ChainNetwork | null {
  if (chainId === 4663) return robinhoodChainNetwork();
  if (chainId === 1) return robinhoodChainParentNetwork();
  return null;
}

/** Named configured client factory: Robinhood Chain (L2). */
export function getRobinhoodChainClients(): ChainClients {
  return getChainClients(robinhoodChainNetwork());
}

/** Named configured client factory: Ethereum mainnet (L1 parent). */
export function getEthereumClients(): ChainClients {
  return getChainClients(robinhoodChainParentNetwork());
}
