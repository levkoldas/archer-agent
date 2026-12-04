/**
 * Shared server-side Robinhood Chain helpers for API routes (§38). The chain
 * plane is independent of brokerage; these helpers resolve the configured
 * network and its RPC tiers.
 */
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain/networks";
/** The configured Robinhood Chain network. */
export function chainNetwork(): ChainNetwork {
  return robinhoodChainNetwork();
}

/** Whether an operator-configured primary RPC exists. */
export function hasManagedRpc(): boolean {
  return Boolean(chainNetwork().rpcUrls.primary);
}
