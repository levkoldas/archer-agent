/**
 * Contract read helpers (§9.1): arbitrary ABI-backed reads, multicall,
 * bytecode, proxy resolution, and revert decoding.
 */
import {
  decodeErrorResult,
  getAddress,
  isAddress,
  keccak256,
  toFunctionSelector,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { eip1967ImplementationSlot } from "./abi.js";
import { getChainClients } from "./client.js";
import { ChainReadError } from "./errors.js";
import type { ChainNetwork } from "./networks.js";

interface ContractReadInput {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  /** Read against archive state when true. */
  archive?: boolean;
  blockNumber?: bigint;
}

interface ReadContractMultiOptions {
  /** Read against archive state when true. */
  archive?: boolean;
  blockNumber?: bigint;
  /**
   * Multicall3 request-size ceiling in bytes (§13). viem's default batching
   * ceiling is 1024 bytes, which splits large contract sets into many outer
   * `eth_call`s; Alchemy bills each outer call, so collection workloads set
   * a provider-safe ceiling such as 64,000 bytes. When the provider rejects
   * the request size, the helper retries with progressively smaller ceilings
   * (adaptive fallback down to 8 KiB) instead of failing the whole batch.
   */
  batchSize?: number;
}

const ADAPTIVE_BATCH_FLOOR_BYTES = 8_192;

export async function readContract(network: ChainNetwork, input: ContractReadInput): Promise<unknown> {
  const clients = getChainClients(network);
  const client = input.archive ? clients.archive : clients.public;
  try {
    return await client.readContract({
      address: getAddress(input.address),
      abi: input.abi,
      functionName: input.functionName,
      ...(input.args ? { args: input.args } : {}),
      ...(input.blockNumber ? { blockNumber: input.blockNumber } : {}),
    });
  } catch (error) {
    throw ChainReadError.from(error, input.address, input.functionName);
  }
}

export async function readContractMulti(
  network: ChainNetwork,
  inputs: ContractReadInput[],
  options: ReadContractMultiOptions = {},
): Promise<Array<{ success: boolean; result?: unknown; error?: string }>> {
  if (inputs.length === 0) return [];
  const clients = getChainClients(network);
  const client = options.archive ? clients.archive : clients.public;
  const contracts = inputs.map((input) => ({
    address: getAddress(input.address),
    abi: input.abi,
    functionName: input.functionName,
    ...(input.args ? { args: input.args } : {}),
  }));

  // Adaptive batch-size fallback (§13): start at the requested ceiling and
  // halve it on provider errors. The lowest supported ceiling is 8 KiB; below
  // that the call is retried once at the floor before surfacing the error.
  let batchSize = options.batchSize;
  let lastError: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const results = await client.multicall({
        contracts,
        ...(options.blockNumber ? { blockNumber: options.blockNumber } : {}),
        ...(batchSize ? { batchSize } : {}),
      });
      return results.map((entry, index) => {
        if (entry.status === "success") {
          return { success: true, result: entry.result };
        }
        const input = inputs[index];
        return {
          success: false,
          error:
            entry.error instanceof Error
              ? decodeRevertReason(entry.error.message, input?.abi)
              : String(entry.error),
        };
      });
    } catch (error) {
      lastError = error;
      if (batchSize === undefined) break;
      const halved = Math.floor(batchSize / 2);
      if (halved < ADAPTIVE_BATCH_FLOOR_BYTES) {
        // One final attempt at the floor, then surface the provider error.
        if (batchSize === ADAPTIVE_BATCH_FLOOR_BYTES) break;
        batchSize = ADAPTIVE_BATCH_FLOOR_BYTES;
        continue;
      }
      batchSize = halved;
    }
  }
  throw ChainReadError.from(lastError ?? new Error("multicall failed"), "multicall", "aggregate3");
}

export async function readContractBytecode(
  network: ChainNetwork,
  address: Address,
  options: { archive?: boolean } = {},
): Promise<Hex | null> {
  const clients = getChainClients(network);
  const client = options.archive ? clients.archive : clients.public;
  try {
    const code = await client.getCode({ address: getAddress(address) });
    return code ?? null;
  } catch (error) {
    throw ChainReadError.from(error, address, "getCode");
  }
}

/**
 * Resolve the EIP-1967 implementation of a proxy. Returns null when the slot
 * reads as empty (not a proxy) or when the read fails.
 */
export async function resolveProxyImplementation(
  network: ChainNetwork,
  address: Address,
): Promise<Address | null> {
  const client = getChainClients(network).public;
  try {
    const value = await client.getStorageAt({
      address: getAddress(address),
      slot: eip1967ImplementationSlot,
    });
    if (!value || value === "0x" || BigInt(value) === 0n) return null;
    return getAddress(`0x${value.slice(-40)}`);
  } catch {
    return null;
  }
}

/** Decode a revert reason from an error message when an ABI is available. */
function decodeRevertReason(message: string, abi?: Abi): string {
  const match = message.match(/0x[0-9a-fA-F]{8,}/);
  if (match && abi) {
    try {
      const decoded = decodeErrorResult({ abi, data: match[0] as Hex });
      const args = decoded.args ?? [];
      return `${decoded.errorName}(${args.map(String).join(", ")})`;
    } catch {
      // fall through to raw message
    }
  }
  return message.slice(0, 500);
}

/** Compute the 4-byte function selector for a signature. */
export function functionSelector(signature: string): Hex {
  return toFunctionSelector(signature);
}

export { isAddress, keccak256 };
