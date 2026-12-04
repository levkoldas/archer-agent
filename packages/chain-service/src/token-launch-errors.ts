import { DomainError } from "@robinhood-agent/shared";
import { z } from "zod";

export const tokenLaunchErrorCodeSchema = z.enum([
  "CHAIN_POLICY_DENIED",
  "CHAIN_UNSUPPORTED",
  "RPC_CHAIN_MISMATCH",
  "RPC_UNAVAILABLE",
  "DEPLOYMENT_ATTESTATION_FAILED",
  "INVALID_TOKEN_NAME",
  "INVALID_TOKEN_SYMBOL",
  "INVALID_METADATA_URL",
  "INVALID_FEE_BENEFICIARY",
  "CREATOR_FEES_DISABLED",
  "TOKEN_ADDRESS_ALREADY_DEPLOYED",
  "SDK_REGISTRY_MISMATCH",
  "CALLDATA_INVARIANT_FAILED",
  "SIMULATION_REVERTED",
  "GAS_ESTIMATION_FAILED",
  "INSUFFICIENT_GAS_BALANCE",
  "PLAN_EXPIRED",
  "PLAN_MUTATED",
  "TERMS_ACKNOWLEDGEMENT_REQUIRED",
  "WALLET_ACCOUNT_MISMATCH",
  "WALLET_CHAIN_MISMATCH",
  "TRANSACTION_REVERTED",
  "RECEIPT_MISMATCH",
  "TRANSACTION_DROPPED",
  "CHAIN_REORG",
]);

export type TokenLaunchErrorCode = z.infer<typeof tokenLaunchErrorCodeSchema>;

const safeMessages: Record<TokenLaunchErrorCode, string> = {
  CHAIN_POLICY_DENIED: "Your chain policy does not allow this transaction as configured.",
  CHAIN_UNSUPPORTED: "This launch is only available on Robinhood Chain.",
  RPC_CHAIN_MISMATCH: "The configured RPC endpoint is connected to the wrong chain.",
  RPC_UNAVAILABLE: "Robinhood Chain could not be reached. Try again later.",
  DEPLOYMENT_ATTESTATION_FAILED: "The launch contracts could not be verified, so preparation was stopped.",
  INVALID_TOKEN_NAME: "The token name could not be encoded by the selected factory.",
  INVALID_TOKEN_SYMBOL: "The token symbol could not be encoded by the selected factory.",
  INVALID_METADATA_URL: "The selected metadata value could not be encoded.",
  INVALID_FEE_BENEFICIARY: "Enter a valid fee-beneficiary address.",
  CREATOR_FEES_DISABLED: "The selected strategy does not expose beneficiary fees.",
  TOKEN_ADDRESS_ALREADY_DEPLOYED: "That name and symbol already resolve to deployed code for this wallet. Change the identity or use a different wallet.",
  SDK_REGISTRY_MISMATCH: "The pinned launch SDK does not match Archer's reviewed deployment.",
  CALLDATA_INVARIANT_FAILED: "The generated launch transaction did not pass Archer's safety checks.",
  SIMULATION_REVERTED: "The launch transaction reverted during simulation and cannot be confirmed.",
  GAS_ESTIMATION_FAILED: "A reliable gas estimate could not be produced.",
  INSUFFICIENT_GAS_BALANCE: "The connected wallet does not have enough ETH for the estimated network fee.",
  PLAN_EXPIRED: "This launch preview expired. Prepare a fresh draft.",
  PLAN_MUTATED: "The launch transaction no longer matches the approved preview.",
  TERMS_ACKNOWLEDGEMENT_REQUIRED: "Accept the current token-launch terms and disclosures before opening the wallet.",
  WALLET_ACCOUNT_MISMATCH: "Reconnect the same wallet that prepared this launch.",
  WALLET_CHAIN_MISMATCH: "Switch the wallet to Robinhood Chain and try again.",
  TRANSACTION_REVERTED: "The launch transaction reverted on chain.",
  RECEIPT_MISMATCH: "The transaction receipt did not contain the exact expected launch events.",
  TRANSACTION_DROPPED: "The launch transaction was dropped before confirmation.",
  CHAIN_REORG: "The launch confirmation was reorganized and is being checked again.",
};

const defaultStatuses: Partial<Record<TokenLaunchErrorCode, number>> = {
  CHAIN_POLICY_DENIED: 403,
  CHAIN_UNSUPPORTED: 400,
  INVALID_TOKEN_NAME: 400,
  INVALID_TOKEN_SYMBOL: 400,
  INVALID_METADATA_URL: 400,
  INVALID_FEE_BENEFICIARY: 400,
  CREATOR_FEES_DISABLED: 409,
  TOKEN_ADDRESS_ALREADY_DEPLOYED: 409,
  INSUFFICIENT_GAS_BALANCE: 409,
  PLAN_EXPIRED: 409,
  PLAN_MUTATED: 409,
  TERMS_ACKNOWLEDGEMENT_REQUIRED: 409,
  WALLET_ACCOUNT_MISMATCH: 409,
  WALLET_CHAIN_MISMATCH: 409,
  TRANSACTION_DROPPED: 409,
  RPC_UNAVAILABLE: 503,
  RPC_CHAIN_MISMATCH: 503,
  DEPLOYMENT_ATTESTATION_FAILED: 503,
  SDK_REGISTRY_MISMATCH: 503,
};

export class TokenLaunchError extends DomainError {
  constructor(code: TokenLaunchErrorCode, options: { details?: Record<string, unknown>; httpStatus?: number } = {}) {
    super(code, safeMessages[code], options.httpStatus ?? defaultStatuses[code] ?? 422, options.details);
  }
}

export function tokenLaunchError(code: TokenLaunchErrorCode, details?: Record<string, unknown>): TokenLaunchError {
  return new TokenLaunchError(code, details ? { details } : {});
}
