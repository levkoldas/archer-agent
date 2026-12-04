/**
 * Standard token/protocol ABIs (§4.1). These cover the universal EVM surface:
 * ERC-20/721/1155, ERC-2612 permits, Permit2, ERC-1271, ERC-4337 entrypoint,
 * Multicall3, and Arbitrum precompiles (ArbSys / ArbGasInfo / NodeInterface).
 */
import { parseAbi, type Abi } from "viem";

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transferFrom(address from, address to, uint256 amount) returns (bool)",
  "function nonces(address owner) view returns (uint256)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
]);

export const erc721Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function getApproved(uint256 tokenId) view returns (address)",
  "function isApprovedForAll(address owner, address operator) view returns (bool)",
  "function approve(address to, uint256 tokenId)",
  "function setApprovalForAll(address operator, bool approved)",
  "function transferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
]);

export const erc1155Abi = parseAbi([
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function balanceOfBatch(address[] accounts, uint256[] ids) view returns (uint256[])",
  "function isApprovedForAll(address account, address operator) view returns (bool)",
  "function setApprovalForAll(address operator, bool approved)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
  "function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)",
  "function uri(uint256 id) view returns (string)",
]);

export const permit2Abi = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function permit(address owner, address token, address spender, uint160 amount, uint48 expiration, uint48 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function nonceBitmap(address owner, uint256 wordPos) view returns (uint256)",
  "function transferFrom(address from, address to, uint160 amount, address token)",
  "function transferFrom2(address from, uint160 amount, address token, address to)",
]);

/** Arbitrum Nitro precompiles (§5.3, §6.3). */
export const arbSysAbi = parseAbi([
  "function arbBlockNumber() view returns (uint256)",
  "function arbBlockHash(uint256 arbBlockNumber) view returns (bytes32)",
  "function arbOSVersion() view returns (uint256)",
  "function getTransactionCountInBlock() view returns (uint256)",
  "function sendTxToL1(address destination, bytes calldata data)",
  "function withdrawEth(address destination)",
]);

export const arbGasInfoAbi = parseAbi([
  "function getPricesInWei() view returns (uint256 gasPriceL2, uint256 gasPriceL1, uint256 l1Folding, uint256 l1Extra, uint256 l1BaseFeeEstimate, uint256 l1CalldataPostingFee)",
  "function getL1BaseFeeEstimate() view returns (uint256)",
  "function getL1GasPriceEstimate() view returns (uint256)",
  "function getL2GasPrice() view returns (uint256)",
  "function getL1CalldataPostingFee() view returns (uint256)",
]);

export const nodeInterfaceAbi = parseAbi([
  "function gasEstimateL1Component(address destination, bytes calldata data) view returns (uint256 gasEstimate)",
  "function gasEstimateL2Component(address destination, bytes calldata data) view returns (uint256 gasEstimate)",
  "function estimateRetryableTicket(uint256 maxSubmissionFee, address sender, uint256 deposit, address l1Destination, uint256 l2CallValue, bytes calldata l2Calldata) view returns (uint256 retryableEstimate)",
  "function currentTxL1BaseFee() view returns (uint256)",
  "function latestBlockNumber() view returns (uint256)",
]);

export const arbRetryableTxAbi = parseAbi([
  "function getBeneficiary(uint256 ticketId) view returns (address)",
  "function getLifetime(uint256 ticketId) view returns (uint256)",
  "function getTimeout(uint256 ticketId) view returns (uint256)",
  "function redeem(uint256 ticketId)",
]);

/** EIP-1967 proxy implementation slot reads. */
export const eip1967ImplementationSlot =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

export const eip1967AdminSlot = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";

export type { Abi };
