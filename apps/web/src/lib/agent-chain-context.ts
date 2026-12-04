import "server-only";

import { resolveExecutionCapability } from "@robinhood-agent/chain-service/capability";

/**
 * Resolve the server-owned wallet context for one agent run. Wallet identities
 * come from the SIWE-verified settings flow; chat input can never select or
 * impersonate an execution wallet. Only external wallet signing is available.
 */
export async function resolveAgentChainContext(userId: string, chainId: number) {
  const capability = await resolveExecutionCapability(userId, chainId);
  const availability: "wallet_signature_required" | "no_execution_wallet" =
    capability.state === "wallet_signature_required" ? "wallet_signature_required" : "no_execution_wallet";

  return {
    availability,
    walletAddress: capability.walletAddress ?? null,
  };
}
