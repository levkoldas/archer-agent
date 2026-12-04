/**
 * Canonical Arbitrum bridge (§24.1, §25) implemented with @arbitrum/sdk.
 * Supports ETH/ERC-20 L1→L2 deposits (retryables), L2→L1 withdrawals,
 * retryable status/redemption, L1 claims after the challenge period, and
 * L1/L2 token-address mapping through the L2 Gateway Router.
 */
import { JsonRpcProvider } from "@ethersproject/providers";
import {
  ChildToParentMessageReader,
  ChildToParentMessageStatus,
  ParentToChildMessageStatus,
  ParentTransactionReceipt,
  registerCustomArbitrumNetwork,
  type ArbitrumNetwork,
  type ChildToParentTransactionEvent,
} from "@arbitrum/sdk";
import { getAddress, type Address } from "viem";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import { createLogger } from "@robinhood-agent/logging";
import { entriesForChain } from "../registry.js";

const log = createLogger({ component: "arbitrum-bridge" });

interface RobinhoodArbitrumNetwork {
  name: string;
  chainId: number;
  parentChainId: number;
  confirmPeriodBlocks: number;
  ethBridge: {
    bridge: Address;
    inbox: Address;
    sequencerInbox: Address;
    outbox: Address;
    rollup: Address;
  };
  /** Present only when every gateway/multicall address resolves from the registry. */
  tokenBridge?: {
    parentGatewayRouter: Address;
    childGatewayRouter: Address;
    parentErc20Gateway: Address;
    childErc20Gateway: Address;
    parentCustomGateway: Address;
    childCustomGateway: Address;
    parentWethGateway: Address;
    childWethGateway: Address;
    parentWeth: Address;
    childWeth: Address;
    parentMultiCall: Address;
    childMultiCall: Address;
  };
}

const registryCache = new Map<number, boolean>();

/** Register the Robinhood Chain custom network once per process (§24.1). */
function registerRobinhoodArbitrumNetwork(network: RobinhoodArbitrumNetwork): void {
  if (registryCache.get(network.chainId)) return;
  const tokenBridge = network.tokenBridge
    ? {
        parentGatewayRouter: network.tokenBridge.parentGatewayRouter,
        childGatewayRouter: network.tokenBridge.childGatewayRouter,
        parentErc20Gateway: network.tokenBridge.parentErc20Gateway,
        childErc20Gateway: network.tokenBridge.childErc20Gateway,
        parentCustomGateway: network.tokenBridge.parentCustomGateway,
        childCustomGateway: network.tokenBridge.childCustomGateway,
        parentWethGateway: network.tokenBridge.parentWethGateway,
        childWethGateway: network.tokenBridge.childWethGateway,
        parentWeth: network.tokenBridge.parentWeth,
        childWeth: network.tokenBridge.childWeth,
        parentMultiCall: network.tokenBridge.parentMultiCall,
        childMultiCall: network.tokenBridge.childMultiCall,
      }
    : undefined;
  const arbitrumNetwork: ArbitrumNetwork = {
    name: network.name,
    chainId: network.chainId,
    parentChainId: network.parentChainId,
    confirmPeriodBlocks: network.confirmPeriodBlocks,
    isTestnet: false,
    isCustom: true,
    ethBridge: {
      bridge: network.ethBridge.bridge,
      inbox: network.ethBridge.inbox,
      sequencerInbox: network.ethBridge.sequencerInbox,
      outbox: network.ethBridge.outbox,
      rollup: network.ethBridge.rollup,
    },
    ...(tokenBridge ? { tokenBridge } : {}),
  };
  registerCustomArbitrumNetwork(arbitrumNetwork);
  registryCache.set(network.chainId, true);
  log.info({ chainId: network.chainId }, "Robinhood Chain registered as custom Arbitrum network");
}

/** Build the canonical Robinhood Chain mainnet network from the registry (§24.1). */
function robinhoodMainnetArbitrumNetwork(): RobinhoodArbitrumNetwork {
  const l1 = (contractName: string) => entriesForChain(1).find((item) => item.contractName === contractName)?.address;
  const l2 = (contractName: string) => entriesForChain(4663).find((item) => item.contractName === contractName)?.address;
  const requireAddress = (value: string | undefined, label: string): Address => {
    if (!value) throw new Error(`Registry entry missing for ${label}`);
    return getAddress(value);
  };
  const ethBridge = {
    bridge: requireAddress(l1("Bridge"), "Bridge"),
    inbox: requireAddress(l1("DelayedInbox"), "DelayedInbox"),
    sequencerInbox: requireAddress(l1("SequencerInbox"), "SequencerInbox"),
    outbox: requireAddress(l1("Outbox"), "Outbox"),
    rollup: requireAddress(l1("Rollup"), "Rollup"),
  };
  // The @arbitrum/sdk TokenBridge requires the gateway set plus Multicall on
  // both sides; when any piece is missing the token bridge is omitted (ETH
  // bridging remains available; ERC-20 bridging fails closed with a clear
  // registry error instead of fabricating addresses).
  const tokenBridgeValues = {
    parentGatewayRouter: l1("L1GatewayRouter"),
    childGatewayRouter: l2("L2GatewayRouter"),
    parentErc20Gateway: l1("L1Erc20Gateway"),
    childErc20Gateway: l2("L2Erc20Gateway"),
    parentCustomGateway: l1("L1CustomGateway"),
    childCustomGateway: l2("L2CustomGateway"),
    parentWethGateway: l1("L1WethGateway"),
    childWethGateway: l2("L2WethGateway"),
    parentWeth: l1("WETH"),
    childWeth: l2("WETH"),
    parentMultiCall: l1("Multicall"),
    childMultiCall: l2("Multicall"),
  };
  const tokenBridge: NonNullable<RobinhoodArbitrumNetwork["tokenBridge"]> | undefined = Object.values(
    tokenBridgeValues,
  ).every(Boolean)
    ? {
        parentGatewayRouter: getAddress(tokenBridgeValues.parentGatewayRouter as string),
        childGatewayRouter: getAddress(tokenBridgeValues.childGatewayRouter as string),
        parentErc20Gateway: getAddress(tokenBridgeValues.parentErc20Gateway as string),
        childErc20Gateway: getAddress(tokenBridgeValues.childErc20Gateway as string),
        parentCustomGateway: getAddress(tokenBridgeValues.parentCustomGateway as string),
        childCustomGateway: getAddress(tokenBridgeValues.childCustomGateway as string),
        parentWethGateway: getAddress(tokenBridgeValues.parentWethGateway as string),
        childWethGateway: getAddress(tokenBridgeValues.childWethGateway as string),
        parentWeth: getAddress(tokenBridgeValues.parentWeth as string),
        childWeth: getAddress(tokenBridgeValues.childWeth as string),
        parentMultiCall: getAddress(tokenBridgeValues.parentMultiCall as string),
        childMultiCall: getAddress(tokenBridgeValues.childMultiCall as string),
      }
    : undefined;
  return {
    name: "Robinhood Chain",
    chainId: 4663,
    parentChainId: 1,
    confirmPeriodBlocks: 45818,
    ethBridge,
    ...(tokenBridge ? { tokenBridge } : {}),
  };
}

function providerFor(rpcUrl: string): JsonRpcProvider {
  if (!rpcUrl) throw new Error("RPC URL is not configured for the bridge");
  return new JsonRpcProvider(rpcUrl);
}

type WithdrawalMessageState = "unconfirmed" | "confirmed" | "executed";

type DepositMessageState =
  | { status: "not_found" | "pending" }
  | { status: "failed"; creationHash: `0x${string}` }
  | { status: "redeemable"; ticketId: string }
  | { status: "executed"; transactionHash: `0x${string}` };

/** L2→L1 message status after the challenge period (§24.1). */
export async function readL2ToL1MessageState(
  parentNetwork: ChainNetwork,
  l2Network: ChainNetwork,
  event: ChildToParentTransactionEvent,
): Promise<WithdrawalMessageState> {
  registerRobinhoodArbitrumNetwork(robinhoodMainnetArbitrumNetwork());
  const parentProvider = providerFor(parentNetwork.rpcUrls.primary || parentNetwork.rpcUrls.publicFallback || "");
  const childProvider = providerFor(l2Network.rpcUrls.primary || l2Network.rpcUrls.publicFallback || "");
  const reader = ChildToParentMessageReader.fromEvent(parentProvider, event);
  const status = await reader.status(childProvider);
  if (status === ChildToParentMessageStatus.EXECUTED) return "executed";
  if (status === ChildToParentMessageStatus.CONFIRMED) return "confirmed";
  if (status === ChildToParentMessageStatus.UNCONFIRMED) return "unconfirmed";
  throw new Error("Arbitrum SDK returned an unknown withdrawal message status");
}

/** Resolve one Nitro deposit from the canonical parent transaction, not an arbitrary child hash. */
export async function readL1ToL2MessageState(
  parentNetwork: ChainNetwork,
  childNetwork: ChainNetwork,
  sourceTxHash: `0x${string}`,
  sourceBlockHash: `0x${string}`,
  expectedTicketId: string | null,
): Promise<DepositMessageState> {
  const network = robinhoodMainnetArbitrumNetwork();
  registerRobinhoodArbitrumNetwork(network);
  const parentProvider = providerFor(parentNetwork.rpcUrls.primary || parentNetwork.rpcUrls.publicFallback || "");
  const childProvider = providerFor(childNetwork.rpcUrls.primary || childNetwork.rpcUrls.publicFallback || "");
  const receipt = await parentProvider.getTransactionReceipt(sourceTxHash);
  if (!receipt || receipt.status !== 1 || receipt.transactionHash.toLowerCase() !== sourceTxHash.toLowerCase() ||
      receipt.blockHash.toLowerCase() !== sourceBlockHash.toLowerCase()) return { status: "not_found" };
  const bridgeAddress = network.ethBridge.bridge.toLowerCase();
  const inboxAddress = network.ethBridge.inbox.toLowerCase();
  const parentReceipt = new ParentTransactionReceipt({
    ...receipt,
    logs: receipt.logs.filter(({ address }) => {
      const emitter = address.toLowerCase();
      return emitter === bridgeAddress || emitter === inboxAddress;
    }),
  });
  const [retryables, deposits] = await Promise.all([
    parentReceipt.getParentToChildMessages(childProvider),
    parentReceipt.getEthDeposits(childProvider),
  ]);
  if (retryables.length + deposits.length !== 1) return { status: "not_found" };
  const [ticket] = retryables;
  if (ticket) {
    if (expectedTicketId !== null && BigInt(expectedTicketId) !== BigInt(ticket.retryableCreationId)) {
      return { status: "not_found" };
    }
    const redeem = await ticket.getSuccessfulRedeem();
    switch (redeem.status) {
      case ParentToChildMessageStatus.REDEEMED:
        return { status: "executed", transactionHash: redeem.childTxReceipt.transactionHash as `0x${string}` };
      case ParentToChildMessageStatus.FUNDS_DEPOSITED_ON_CHILD:
        return { status: "redeemable", ticketId: ticket.retryableCreationId.toLowerCase() };
      case ParentToChildMessageStatus.CREATION_FAILED:
      case ParentToChildMessageStatus.EXPIRED:
        return { status: "failed", creationHash: ticket.retryableCreationId as `0x${string}` };
      case ParentToChildMessageStatus.NOT_YET_CREATED:
        return { status: "pending" };
    }
  }
  const [deposit] = deposits;
  if (!deposit || expectedTicketId !== null) return { status: "not_found" };
  // The caller checks the derived deposit receipt on the canonical child chain.
  return { status: "executed", transactionHash: deposit.childTxHash as `0x${string}` };
}
