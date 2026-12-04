import { z } from "zod";
import { externalReadCache, fingerprint, jsonCodec, policy, type ReadMode } from "@robinhood-agent/cache";
/**
 * Token-standard helpers (§9.1, §9.2): balances, metadata, allowances, and
 * plan builders for transfers/approvals.
 */
import { encodeFunctionData, getAddress, type Address } from "viem";
import { erc1155Abi, erc20Abi, erc721Abi } from "./abi.js";
import { readContract } from "./contract.js";
import { ChainReadError } from "./errors.js";
import type { ChainNetwork } from "./networks.js";
import type { TransactionPlan } from "./plans.js";

type TokenStandard = "erc20" | "erc721" | "erc1155";

interface TokenMetadata {
  standard: TokenStandard;
  address: Address;
  name?: string;
  symbol?: string;
  decimals?: number;
}

/** Display fields cache independently; execution establishes decimals in its own phase. */
export async function readTokenMetadata(network: ChainNetwork, address: Address, standard: TokenStandard = "erc20", mode: ReadMode = "strict"): Promise<TokenMetadata> {
  const normalized = getAddress(address);
  const abi = standard === "erc721" ? erc721Abi : standard === "erc1155" ? erc1155Abi : erc20Abi;
  const field = async <T>(name: string, decoder: z.ZodType<T>) => {
    const result = await externalReadCache.read({
      identity: { environment: process.env["NODE_ENV"] ?? "development", provider: "erc-metadata", operation: name, configuration: fingerprint([network.id, network.rpcUrls]), decoderVersion: standard, scope: "public", revision: "0", arguments: { address: normalized.toLowerCase(), standard } },
      policy: policy(`erc.display.${name}`, 300_000), mode, codec: jsonCodec(decoder),
      loader: async signal => { signal.throwIfAborted(); const payload = decoder.parse(await readContract(network, { address: normalized, abi, functionName: name })); signal.throwIfAborted(); return { payload }; },
    });
    return result.observation.payload;
  };
  const [name, symbol, decimals] = await Promise.all([
    field("name", z.string()).catch(() => undefined),
    field("symbol", z.string()).catch(() => undefined),
    standard === "erc20" ? field("decimals", z.number().int().min(0).max(255)).catch(error => { if (mode === "strict") throw error; return undefined; }) : Promise.resolve(undefined),
  ]);
  return { standard, address: normalized, ...(name === undefined ? {} : { name }), ...(symbol === undefined ? {} : { symbol }), ...(decimals === undefined ? {} : { decimals }) };
}

export async function readErc20Balance(
  network: ChainNetwork,
  token: Address,
  owner: Address,
): Promise<bigint> {
  try {
    const value = await readContract(network, {
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
    });
    return typeof value === "bigint" ? value : BigInt(String(value));
  } catch (error) {
    throw ChainReadError.from(error, token, "balanceOf");
  }
}

export async function readErc20Allowance(
  network: ChainNetwork,
  token: Address,
  owner: Address,
  spender: Address,
): Promise<bigint> {
  try {
    const value = await readContract(network, {
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, spender],
    });
    return typeof value === "bigint" ? value : BigInt(String(value));
  } catch (error) {
    throw ChainReadError.from(error, token, "allowance");
  }
}

// ---------------------------------------------------------------------------
// Plan builders (§11). These never submit; they construct immutable plans
// that flow through simulation → policy → approval → execution.
// ---------------------------------------------------------------------------

export function erc20TransferPlan(
  network: ChainNetwork,
  from: Address,
  token: Address,
  to: Address,
  amount: bigint,
): TransactionPlan {
  return {
    type: "transaction",
    chainId: network.id,
    from,
    to: getAddress(token),
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
  };
}

export function erc20ApprovePlan(
  network: ChainNetwork,
  from: Address,
  token: Address,
  spender: Address,
  amount: bigint,
): TransactionPlan {
  return {
    type: "transaction",
    chainId: network.id,
    from,
    to: getAddress(token),
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
  };
}

export function nativeTransferPlan(
  network: ChainNetwork,
  from: Address,
  to: Address,
  amount: bigint,
): TransactionPlan {
  return {
    type: "transaction",
    chainId: network.id,
    from,
    to: getAddress(to),
    value: amount,
    data: "0x",
  };
}
