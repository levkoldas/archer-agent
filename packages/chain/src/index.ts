/**
 * Generic EVM infrastructure (§4.1). Robinhood-agnostic and free of any
 * brokerage dependency. Everything blockchain-specific lives here or in
 * `@robinhood-agent/robinhood-chain` — never in `@robinhood-agent/crypto`.
 */

export {
  erc20Abi,
  erc721Abi,
  erc1155Abi,
  permit2Abi,
  arbSysAbi,
  arbGasInfoAbi,
  arbRetryableTxAbi,
  nodeInterfaceAbi,
  eip1967ImplementationSlot,
  eip1967AdminSlot,
} from "./abi.js";
export { getChainClients, checkChainConnection } from "./client.js";
export type { ChainClients } from "./client.js";
export { ETHEREUM_MAINNET, viemChainFromNetwork } from "./networks.js";
export type { ChainMetadata, ChainNetwork } from "./networks.js";
export {
  functionSelector,
  readContract,
  readContractBytecode,
  readContractMulti,
  resolveProxyImplementation,
} from "./contract.js";
export {
  ChainApprovalExpiredError,
  ChainApprovalMismatchError,
  ChainEligibilityError,
  ChainError,
  ChainGasEstimationError,
  ChainPolicyError,
  ChainProposalExpiredError,
  ChainProposalNotFoundError,
  ChainProposalWalletMismatchError,
  ChainQuarantineError,
  ChainReadError,
  ChainSimulationError,
  ChainSubmissionError,
} from "./errors.js";
export { recoverTypedDataSigner } from "./eip712.js";
export type {
  ChainSessionPolicy,
  UserOperationStatus,
} from "./eip4337.js";
export {
  erc20ApprovePlan,
  erc20TransferPlan,
  nativeTransferPlan,
  readErc20Allowance,
  readErc20Balance,
  readTokenMetadata,
} from "./tokens.js";
export {
  applyBoundedGasLimitMargin,
  estimateTransactionGas,
  GAS_LIMIT_MARGIN_BPS,
  readL1BlockNumberForTransaction,
  readTransactionStatus,
  simulateTransaction,
} from "./transaction.js";
export type {
  TransactionFinalityStage,
} from "./transaction.js";
export {
  planFromStorage,
  planFromTransport,
  planToStorage,
  planHash,
  validateExecutionPlan,
} from "./plans.js";
export { canonicalSerialize, domainHashedHex, hashHex } from "./canonical.js";
export { encodeFunctionData } from "viem";
export type {
  BatchTransactionPlan,
  BridgePlan,
  ExecutionPlan,
  TransactionPlan,
  TypedDataPlan,
  UserOperationPlan,
} from "./plans.js";
