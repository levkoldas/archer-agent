/**
 * Generic EVM network descriptors (§5). This package is Robinhood-agnostic
 * EVM infrastructure; Robinhood Chain specifics live in
 * `@robinhood-agent/robinhood-chain`.
 *
 * Two distinct shapes exist so that code performing RPC can never receive a
 * metadata-only object:
 *  - `ChainMetadata`: a static descriptor (chain identity, explorer, viem
 *    chain). It intentionally carries NO rpcUrls — it is not executable.
 *  - `ChainNetwork`: a metadata object plus operator-configured
 *    RPC endpoints. Its `primary` URL is required and must be non-empty;
 *    `getChainClients()` rejects configured networks without one.
 */
import { defineChain, type Chain } from "viem";
import { mainnet } from "viem/chains";

/** Static chain identity — never directly usable for RPC. */
export interface ChainMetadata {
  /** EIP-155 chain id. */
  id: number;
  /** Parent/underlying L1 chain id for L2 networks (the network itself for L1). */
  parentChainId: number;
  name: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  explorerUrl: string;
  /** Underlying viem Chain descriptor used for client construction. */
  viemChain: Chain;
}

/** Operator-configured network with an explicit, required primary RPC. */
export interface ChainNetwork extends ChainMetadata {
  rpcUrls: {
    /** Primary managed RPC (e.g. Alchemy). Required; must be non-empty. */
    primary: string;
    websocket?: string;
    archive?: string;
    /** Explicitly opt-in development/emergency fallback — never implicit. */
    publicFallback?: string;
  };
}

interface ChainNetworkOptions {
  primaryRpc?: string;
  websocketRpc?: string;
  archiveRpc?: string;
  publicFallbackRpc?: string;
}

/** Build a viem chain descriptor honoring operator-configured RPC URLs. */
export function viemChainFromNetwork(base: Chain, options: ChainNetworkOptions): Chain {
  const urls = [
    options.primaryRpc ?? base.rpcUrls.default.http[0],
    ...(options.publicFallbackRpc ? [options.publicFallbackRpc] : []),
  ].filter((value): value is string => Boolean(value));
  return defineChain({
    ...base,
    rpcUrls: {
      default: {
        http: urls,
        ...(options.websocketRpc ? { webSocket: [options.websocketRpc] } : {}),
      },
    },
  });
}

/** Ethereum mainnet metadata (no RPC — use `robinhoodChainParentNetwork()`). */
export const ETHEREUM_MAINNET: ChainMetadata = {
  id: mainnet.id,
  parentChainId: mainnet.id,
  name: "Ethereum",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  explorerUrl: "https://etherscan.io",
  viemChain: mainnet,
};
