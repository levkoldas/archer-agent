/**
 * Robinhood Chain status & full-node health (§33, §34). Read-only governance/
 * rollup/bridge observations and self-hosted Nitro node health checks. No
 * governance-signing/admin operations are ever exposed unless the application
 * is explicitly provisioned as an authorized operator.
 */
import { checkChainConnection } from "@robinhood-agent/chain/client";
import { readContract } from "@robinhood-agent/chain/contract";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import { parseAbi } from "viem";
import { getRobinhoodGasComponents, getSequencerHealth } from "./l2.js";
import { networkForChainId } from "./networks.js";
import { entriesForChain } from "./registry.js";

const bridgeAbi = parseAbi([
  "function pendingCount() view returns (uint256)",
  "function activeOutboxCount() view returns (uint256)",
]);

const rollupAbi = parseAbi([
  "function latestConfirmedPreliminaryNode() view returns (uint64)",
  "function firstUnresolvedNode() view returns (uint64)",
  "function latestNodeCreated() view returns (uint64)",
]);

export interface ChainStatus {
  chainId: number;
  ok: boolean;
  connected: boolean;
  l2BlockNumber?: string;
  sequencerHealth: { ok: boolean };
  gas?: { l2GasPriceWei: string; l1BaseFeeEstimateWei: string };
  bridge?: { pendingCount: string; activeOutboxCount: string };
  rollup?: { latestConfirmedNode: string; firstUnresolvedNode: string; latestNodeCreated: string };
  selfHosted?: NodeHealth;
  checkedAt: string;
}

export interface NodeHealth {
  chainIdOk: boolean;
  latestL2Block?: string;
  arbSysBlock?: string;
  syncLagBlocks?: number;
  rpcLatencyMs?: number;
  l1ExecutionReachable: boolean;
  l1BeaconReachable?: boolean;
}

/** Full chain status combining L2, sequencer, bridge and rollup reads. */
export async function getChainStatus(network: ChainNetwork): Promise<ChainStatus> {
  // Independent L2/sequencer/gas stages run concurrently; the ArbSys block
  // value from getSequencerHealth is reused instead of a duplicate read.
  const [health, sequencerHealth, gas] = await Promise.all([
    checkChainConnection(network),
    getSequencerHealth(network),
    getRobinhoodGasComponents(network).catch(() => undefined),
  ]);
  const l2Block = sequencerHealth.l2Block;
  const bridgeAddress = entriesForChain(network.id).find((item) => item.contractName === "Bridge")?.address;
  const rollupAddress = entriesForChain(1).find((item) => item.contractName === "Rollup")?.address;
  // Both bridge reads target the same contract; issue them in one batch.
  const [bridge, activeOutbox] = await Promise.all([
    bridgeAddress
      ? readContract(network, { address: bridgeAddress, abi: bridgeAbi, functionName: "pendingCount" })
          .then((value) => ({ pendingCount: String(value) }))
          .catch(() => undefined)
      : Promise.resolve(undefined),
    bridgeAddress
      ? readContract(network, { address: bridgeAddress, abi: bridgeAbi, functionName: "activeOutboxCount" })
          .then((value) => String(value))
          .catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  let rollupState: ChainStatus["rollup"];
  const parentNetwork = networkForChainId(network.parentChainId);
  if (rollupAddress && parentNetwork) {
    const [latestConfirmedNode, firstUnresolvedNode, latestNodeCreated] = await Promise.all([
      readContract(parentNetwork, {
        address: rollupAddress,
        abi: rollupAbi,
        functionName: "latestConfirmedPreliminaryNode",
      }).catch(() => undefined),
      readContract(parentNetwork, {
        address: rollupAddress,
        abi: rollupAbi,
        functionName: "firstUnresolvedNode",
      }).catch(() => undefined),
      readContract(parentNetwork, {
        address: rollupAddress,
        abi: rollupAbi,
        functionName: "latestNodeCreated",
      }).catch(() => undefined),
    ]);
    const asString = (value: unknown): string => (typeof value === "bigint" || typeof value === "string" ? value.toString() : JSON.stringify(value) ?? "0");
    if (latestConfirmedNode !== undefined) {
      rollupState = {
        latestConfirmedNode: asString(latestConfirmedNode),
        firstUnresolvedNode: firstUnresolvedNode !== undefined ? asString(firstUnresolvedNode) : "0",
        latestNodeCreated: latestNodeCreated !== undefined ? asString(latestNodeCreated) : "0",
      };
    }
  }
  return {
    chainId: network.id,
    ok: health.ok && sequencerHealth.ok,
    connected: health.ok,
    ...(l2Block !== undefined ? { l2BlockNumber: l2Block.toString() } : {}),
    sequencerHealth: { ok: sequencerHealth.ok },
    ...(gas ? { gas: { l2GasPriceWei: gas.l2GasPriceWei.toString(), l1BaseFeeEstimateWei: gas.l1BaseFeeEstimateWei.toString() } } : {}),
    ...(bridge ? { bridge: { pendingCount: bridge.pendingCount, activeOutboxCount: activeOutbox ?? "0" } } : {}),
    ...(rollupState ? { rollup: rollupState } : {}),
    checkedAt: new Date().toISOString(),
  };
}
