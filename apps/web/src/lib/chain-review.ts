import "server-only";

import { planFromStorage, readTokenMetadata } from "@robinhood-agent/chain";
import type { ChainNetwork } from "@robinhood-agent/chain";
import type { ActionFacts } from "@robinhood-agent/chain-service";
import { getAddress } from "viem";
import type { ChainActionIntentRow } from "@robinhood-agent/chain-service";

export interface ChainReviewAsset {
  address: string;
  symbol?: string;
  decimals?: number;
}

interface ChainReviewDto {
  kind: string;
  actionClass: string;
  protocol?: string;
  riskClass?: string;
  from: string;
  to?: string;
  nativeValueWei?: string;
  input?: { asset: ChainReviewAsset; maximum?: string };
  output?: { asset: ChainReviewAsset; minimum?: string };
  slippageBps?: number;
  allowance?: {
    token: string;
    spender: string;
    requestedAmount: string;
    unlimited: boolean;
    currentAllowance?: string;
    source: string;
  };
  bridge?: {
    destinationChainId: number;
    sourceToken: string;
    destinationToken: string;
    sourceAmount: string;
    minimumDestinationAmount?: string;
    provider: string;
  };
  quoteExpiresAt?: string;
  unverifiedTarget: boolean;
  restrictedCapabilities: string[];
}

/**
 * Build the trusted immutable economic review from ActionFacts + plan. This is
 * what the confirmation UI shows instead of raw wei/calldata internals.
 */
export async function buildChainReview(
  network: ChainNetwork,
  intent: ChainActionIntentRow,
): Promise<ChainReviewDto> {
  const facts = (intent.assetFlows ?? null) as ActionFacts | null;
  const plan = planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
  const from = facts?.executionAccount ?? "";
  const nativeValueWei = facts?.nativeFlows[0]?.valueWei;

  // Input and output token metadata are independent reads; fetch both
  // concurrently instead of serializing two RPC round trips per review.
  const [input, output] = await Promise.all([
    facts?.inputToken
      ? assetMeta(network, facts.inputToken).then((asset) =>
          facts.inputMaximum ? { asset, maximum: facts.inputMaximum } : { asset },
        )
      : Promise.resolve(undefined),
    facts?.outputToken
      ? assetMeta(network, facts.outputToken).then((asset) =>
          facts.outputMinimum ? { asset, minimum: facts.outputMinimum } : { asset },
        )
      : Promise.resolve(undefined),
  ]);

  const allowance = facts?.allowanceChanges[0]
    ? {
        token: facts.allowanceChanges[0].token,
        spender: facts.allowanceChanges[0].spender,
        requestedAmount: facts.allowanceChanges[0].amount,
        unlimited: facts.allowanceChanges[0].unlimited,
        source: facts.allowanceChanges[0].source ?? "proposal",
      }
    : undefined;

  const bridge = facts?.bridgeDestinationChainId
    ? {
        destinationChainId: facts.bridgeDestinationChainId,
        sourceToken: facts.inputToken ?? (plan.type === "bridge" ? plan.sourceToken : ""),
        destinationToken: facts.outputToken ?? (plan.type === "bridge" ? plan.destinationToken : ""),
        sourceAmount: facts.inputMaximum ?? (plan.type === "bridge" ? plan.amount.toString() : ""),
        ...(facts.outputMinimum ? { minimumDestinationAmount: facts.outputMinimum } : {}),
        provider: facts.protocol ?? (plan.type === "bridge" ? plan.provider : ""),
      }
    : undefined;

  return {
    kind: intent.kind,
    actionClass: intent.actionClass,
    ...(facts?.protocol ? { protocol: facts.protocol } : {}),
    ...(intent.riskClass ? { riskClass: intent.riskClass } : {}),
    from,
    ...(facts?.target ? { to: facts.target } : {}),
    ...(nativeValueWei ? { nativeValueWei } : {}),
    ...(input ? { input } : {}),
    ...(output ? { output } : {}),
    ...(facts?.slippageBps !== undefined ? { slippageBps: facts.slippageBps } : {}),
    ...(allowance ? { allowance } : {}),
    ...(bridge ? { bridge } : {}),
    ...(intent.quoteExpiresAt ? { quoteExpiresAt: intent.quoteExpiresAt.toISOString() } : {}),
    unverifiedTarget: facts?.unverifiedTarget ?? false,
    restrictedCapabilities: facts?.restrictedCapabilities ?? [],
  };
}

async function assetMeta(network: ChainNetwork, address: string): Promise<ChainReviewAsset> {
  try {
    const metadata = await readTokenMetadata(network, getAddress(address), "erc20").catch(() => null);
    return {
      address: getAddress(address),
      ...(metadata?.symbol ? { symbol: metadata.symbol } : {}),
      ...(metadata?.decimals !== undefined ? { decimals: metadata.decimals } : {}),
    };
  } catch {
    return { address };
  }
}
