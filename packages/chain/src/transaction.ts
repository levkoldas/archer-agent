/**
 * Transaction-level operations (§9.1, §9.2): simulation, gas estimation,
 * receipts, and staged finality. Robinhood Chain confirmations are
 * staged (§12): sequencer soft-confirmation, L1 posting, Ethereum finality —
 * never a single boolean `confirmed`.
 *
 * Robinhood Chain is an Arbitrum Nitro chain: `eth_estimateGas` includes both
 * L2 execution and the L1 poster-gas buffer, and a transaction is
 * `posted_to_l1` only when the L1 block number recorded on ITS OWN block is
 * populated — never the latest block.
 */
import {
  decodeErrorResult,
  encodeFunctionData,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { getChainClients } from "./client.js";
import {
  ChainGasEstimationError,
  ChainSimulationError,
} from "./errors.js";
import type { ChainNetwork } from "./networks.js";
import { functionSelector } from "./contract.js";

interface SimulateTransactionInput {
  from: Address;
  to: Address;
  value?: bigint;
  data?: Hex;
  abi?: Abi;
  functionName?: string;
  args?: readonly unknown[];
}

interface SimulationResult {
  success: boolean;
  /** Decoded revert reason when the simulation failed. */
  revertReason?: string;
  /** Raw revert data (selector + args) when available. */
  revertData?: string;
  gasUsed?: bigint;
}

const revertHexPattern = /^0x(?:[0-9a-fA-F]{2}){4,}$/;

/** Find structured RPC revert bytes without scraping the rendered request
 * message (which can contain the complete calldata and credential-bearing
 * endpoint details). viem nests RpcRequestError under CallExecutionError. */
function structuredRevertData(error: unknown, depth = 0, seen = new WeakSet<object>()): Hex | undefined {
  if (depth > 8 || typeof error !== "object" || error === null || seen.has(error)) return undefined;
  seen.add(error);
  const record = error as Record<string, unknown>;
  for (const key of ["data", "raw", "cause", "error", "originalError", "result"] as const) {
    const candidate = record[key];
    if (typeof candidate === "string" && revertHexPattern.test(candidate)) return candidate as Hex;
    const nested = structuredRevertData(candidate, depth + 1, seen);
    if (nested) return nested;
  }
  return undefined;
}

function decodedRevertReason(abi: Abi | undefined, revertData: Hex | undefined): string {
  if (!revertData) return "Unknown contract revert";
  if (abi) {
    try {
      const decoded = decodeErrorResult({ abi, data: revertData });
      const args = decoded.args ?? [];
      return `${decoded.errorName}(${args.map(String).join(", ")})`;
    } catch {
      // The selector alone is safe diagnostic context; the full bytes stay on
      // the structured error and are never copied into user-visible messages.
    }
  }
  return `Unknown contract revert (${revertData.slice(0, 10)})`;
}

/** Simulate a raw call. Deterministic and side-effect free (§13 step 12). */
export async function simulateTransaction(
  network: ChainNetwork,
  input: SimulateTransactionInput,
): Promise<SimulationResult> {
  const client = getChainClients(network).public;
  const data =
    input.data ??
    (input.abi && input.functionName
      ? encodeFunctionData({
          abi: input.abi,
          functionName: input.functionName,
          ...(input.args ? { args: input.args } : {}),
        })
      : "0x");
  try {
    await client.call({
      account: input.from,
      to: input.to,
      value: input.value ?? 0n,
      data,
    });
    return { success: true };
  } catch (error) {
    const revertData = structuredRevertData(error);
    const revertReason = decodedRevertReason(input.abi, revertData);
    throw new ChainSimulationError(revertReason, revertData, { to: input.to });
  }
}

interface EstimateGasInput {
  from: Address;
  to: Address;
  value?: bigint;
  data?: Hex;
}

interface GasComponents {
  /** Total estimated gas units. */
  gasUnits: bigint;
  /** Wallet gas limit after the fixed, bounded 20% safety margin. */
  gasLimit: bigint;
  /** RPC gas estimate; on Nitro this already includes the L1 poster-gas buffer. */
  l2Component: bigint;
  /** Cost outside the RPC gas limit (zero for Nitro's estimateGas model). */
  l1Component: bigint;
  /** Conservative maximum cost in wei after the bounded gas margin. */
  estimatedCostWei: bigint;
  /** Fee data as reported by the RPC. */
  feeData: {
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  };
}

export const GAS_LIMIT_MARGIN_BPS = 2_000;
const GAS_BPS_DENOMINATOR = 10_000n;

export function applyBoundedGasLimitMargin(gasUnits: bigint): bigint {
  if (gasUnits <= 0n) throw new ChainGasEstimationError("Gas estimate must be positive");
  const multiplier = GAS_BPS_DENOMINATOR + BigInt(GAS_LIMIT_MARGIN_BPS);
  return (gasUnits * multiplier + GAS_BPS_DENOMINATOR - 1n) / GAS_BPS_DENOMINATOR;
}

export async function estimateTransactionGas(
  network: ChainNetwork,
  input: EstimateGasInput,
): Promise<GasComponents> {
  const client = getChainClients(network).public;
  try {
    const [gasUnits, feeData] = await Promise.all([
      client.estimateGas({
        account: input.from,
        to: input.to,
        value: input.value ?? 0n,
        ...(input.data ? { data: input.data } : {}),
      }),
      client.estimateFeesPerGas(),
    ]);
    const maxFeePerGas = feeData.maxFeePerGas;
    const maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;
    const gasLimit = applyBoundedGasLimitMargin(gasUnits);

    // Nitro's eth_estimateGas result already includes the poster-gas buffer
    // for parent-chain calldata. Multiplying the bounded gas limit by the fee
    // cap covers both portions; adding ArbGasInfo pricing again double-counts
    // the L1 component.
    return {
      gasUnits,
      gasLimit,
      l2Component: gasUnits,
      l1Component: 0n,
      estimatedCostWei: gasLimit * maxFeePerGas,
      feeData: { maxFeePerGas, maxPriorityFeePerGas },
    };
  } catch (error) {
    throw new ChainGasEstimationError(
      error instanceof Error ? error.message.slice(0, 500) : String(error),
      { to: input.to },
    );
  }
}

export type TransactionFinalityStage =
  | "pending"
  | "soft_confirmed"
  | "posted_to_l1"
  | "finalized"
  | "reverted";

interface TransactionStatus {
  stage: TransactionFinalityStage;
  receipt: {
    status: "success" | "reverted";
    blockNumber: bigint;
    blockHash: Hex;
    effectiveGasPrice: bigint;
    gasUsed: bigint;
    logs: unknown[];
  } | null;
}

/**
 * Read the L1 block number recorded on the block that CONTAINS a specific
 * transaction. On Arbitrum Nitro each L2 block header carries `l1BlockNumber`
 * once the batch that includes it has been posted to Ethereum. This is
 * per-transaction evidence — never the latest block's metadata.
 */
export async function readL1BlockNumberForTransaction(
  network: ChainNetwork,
  hash: Hex,
  receipt?: { blockNumber: bigint } | null,
): Promise<bigint | undefined> {
  const client = getChainClients(network).public;
  const r = receipt ?? (await client.getTransactionReceipt({ hash }).catch(() => null));
  if (!r) return undefined;
  const block = await client.getBlock({ blockNumber: r.blockNumber }).catch(() => null);
  if (!block) return undefined;
  const l1BlockNumber = (block as { l1BlockNumber?: bigint }).l1BlockNumber;
  return typeof l1BlockNumber === "bigint" && l1BlockNumber > 0n ? l1BlockNumber : undefined;
}

/**
 * Read a receipt and classify the confirmation stage. On Arbitrum Nitro a
 * sequencer-included transaction is *soft-confirmed*; `posted_to_l1` is
 * reached only when the block containing THIS transaction exposes a positive
 * `l1BlockNumber` (the batch was posted to Ethereum). Full L1 finality is
 * tracked by the caller through the parent network.
 */
export async function readTransactionStatus(
  network: ChainNetwork,
  hash: Hex,
): Promise<TransactionStatus | null> {
  const client = getChainClients(network).public;
  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash });
  } catch {
    return { stage: "pending", receipt: null };
  }
  const reverted = receipt.status === "reverted";
  if (reverted) {
    return {
      stage: "reverted",
      receipt: {
        status: receipt.status,
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash,
        effectiveGasPrice: receipt.effectiveGasPrice,
        gasUsed: receipt.gasUsed,
        logs: receipt.logs,
      },
    };
  }
  // The receipt fetched above is passed through so the L1 block lookup does
  // not issue a second identical getTransactionReceipt.
  const l1BlockNumber = await readL1BlockNumberForTransaction(network, hash, receipt).catch(() => undefined);
  return {
    stage: l1BlockNumber !== undefined ? "posted_to_l1" : "soft_confirmed",
    receipt: {
      status: receipt.status,
      blockNumber: receipt.blockNumber,
      blockHash: receipt.blockHash,
      effectiveGasPrice: receipt.effectiveGasPrice,
      gasUsed: receipt.gasUsed,
      logs: receipt.logs,
    },
  };
}

export { functionSelector };
