/**
 * ERC-4337 account-abstraction structures (§8). Robinhood Chain supports
 * ERC-4337 natively; bundler/gas-sponsorship execution is delegated to the
 * chain-service smart-account path (Alchemy Wallet APIs on the server) and the
 * browser execution layer for embedded signers.
 */
import type { Address, Hex } from "viem";

export type UserOperationStatus =
  | { state: "not_found" }
  | { state: "pending" }
  | {
      state: "confirmed" | "reverted";
      userOpHash: Hex;
      transactionHash: Hex;
      blockNumber: bigint;
    };

/** Session permission bounds (§8.3). Never grant a root session in product flows. */
export interface ChainSessionPolicy {
  chainIds: number[];
  expiresAt: string;
  contracts: Address[];
  functionSelectors?: Hex[];
  nativeSpendLimit?: string;
  tokenSpendLimits: Array<{ token: Address; maximum: string }>;
  recipientAllowlist?: Address[];
  maximumGasPerCall?: string;
  maximumCalls?: number;
}
