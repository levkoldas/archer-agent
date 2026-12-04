/**
 * L2-specific behavior (§5.3). Robinhood Chain is Arbitrum Nitro: block.number
 * is an estimated L1 block, the real L2 block comes from ArbSys, fees split
 * into L2 execution + L1 data costs, and L1→L2 calls use address aliasing.
 * Ordering is first-come-first-served — raising priority fees never helps.
 */
import { type Chain, type PublicClient } from "viem";
import { nodeInterfaceAbi } from "@robinhood-agent/chain";
import { arbSysAbi } from "@robinhood-agent/chain";
import { arbGasInfoAbi } from "@robinhood-agent/chain";
import { getChainClients, readContract } from "@robinhood-agent/chain";
import type { ChainNetwork } from "@robinhood-agent/chain";

/** Actual L2 block number from ArbSys (§5.3). */
export async function getRobinhoodL2BlockNumber(network: ChainNetwork): Promise<bigint> {
  const value = await readContract(network, {
    address: "0x0000000000000000000000000000000000000064",
    abi: arbSysAbi,
    functionName: "arbBlockNumber",
  });
  return typeof value === "bigint" ? value : BigInt(String(value));
}

export interface RobinhoodGasComponents {
  l2GasPriceWei: bigint;
  l1BaseFeeEstimateWei: bigint;
  l1CalldataPostingFeeWei: bigint;
  /** Estimated total cost for the given gas + calldata, in wei. */
  estimatedTotalCostWei(gasUnits: bigint, calldataBytes: number): bigint;
}

/** Read current L2/L1 gas components from ArbGasInfo (§5.3). */
export async function getRobinhoodGasComponents(network: ChainNetwork): Promise<RobinhoodGasComponents> {
  const result = await readContract(network, {
    address: "0x000000000000000000000000000000000000006c",
    abi: arbGasInfoAbi,
    functionName: "getPricesInWei",
  });
  if (!Array.isArray(result)) throw new Error("ArbGasInfo.getPricesInWei returned an unexpected shape");
  const gasPriceL2 = typeof result[0] === "bigint" ? result[0] : BigInt(String(result[0] ?? "0"));
  const l1BaseFeeEstimate = typeof result[4] === "bigint" ? result[4] : BigInt(String(result[4] ?? "0"));
  const l1CalldataPostingFee = typeof result[5] === "bigint" ? result[5] : BigInt(String(result[5] ?? "0"));
  return {
    l2GasPriceWei: gasPriceL2,
    l1BaseFeeEstimateWei: l1BaseFeeEstimate,
    l1CalldataPostingFeeWei: l1CalldataPostingFee,
    estimatedTotalCostWei(gasUnits: bigint, calldataBytes: number) {
      return gasUnits * gasPriceL2 + l1CalldataPostingFee * BigInt(calldataBytes);
    },
  };
}

export type SequencerHealth = {
  ok: boolean;
  /** ArbSys L2 block number. */
  l2Block?: bigint;
  /** Latest block reported by the RPC (may be L1-estimated). */
  rpcBlock?: bigint;
  /** True when the RPC is returning blocks (NodeInterface.latestBlockNumber). */
  nodeInterfaceBlock?: bigint;
};

/** Sequencer health via NodeInterface + RPC comparison (§5.3, §34). */
export async function getSequencerHealth(network: ChainNetwork): Promise<SequencerHealth> {
  const clients = getChainClients(network);
  const [l2Block, rpcBlock, nodeBlock] = await Promise.all([
    getRobinhoodL2BlockNumber(network).catch(() => undefined),
    clients.public.getBlockNumber({ cacheTime: 0 }).catch(() => undefined),
    readContract(network, {
      address: "0x00000000000000000000000000000000000000c8",
      abi: nodeInterfaceAbi,
      functionName: "latestBlockNumber",
    })
      .then((value) => (typeof value === "bigint" ? value : BigInt(String(value))))
      .catch(() => undefined),
  ]);
  // A healthy Nitro node reports blocks through both paths; divergence or
  // missing data marks the sequencer/RPC as unhealthy for mutation purposes.
  const ok = l2Block !== undefined && rpcBlock !== undefined && l2Block <= rpcBlock + 5n;
  return {
    ok,
    ...(l2Block !== undefined ? { l2Block } : {}),
    ...(rpcBlock !== undefined ? { rpcBlock } : {}),
    ...(nodeBlock !== undefined ? { nodeInterfaceBlock: nodeBlock } : {}),
  };
}

export type { Chain, PublicClient };
