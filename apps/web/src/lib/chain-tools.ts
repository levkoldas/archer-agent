/**
 * Robinhood Chain agent tools (§36, §37). Rich read tools plus
 * application-owned proposal/status tools. The model never receives a raw
 * execution primitive and never transports calldata: provider/build output is
 * persisted server-side as an immutable ProposalSnapshot and the model only
 * ever references it by opaque `proposalId`. Every side effect is an
 * application-owned intent whose facts are derived server-side.
 */
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { getAddress, isAddress, type Hex } from "viem";
import {
  erc20ApprovePlan,
  erc20TransferPlan,
  nativeTransferPlan,
  readErc20Balance,
} from "@robinhood-agent/chain/tokens";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import type { ExecutionPlan } from "@robinhood-agent/chain/plans";
import { ROBINHOOD_CHAIN_USDG } from "@robinhood-agent/robinhood-chain/contracts";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain/networks";
import type { BridgeRouterResult } from "@robinhood-agent/robinhood-chain/bridge/router";
import type { SwapRouterResult } from "@robinhood-agent/robinhood-chain/swap/types";
import { db, schema } from "@robinhood-agent/db";
import { and, eq } from "drizzle-orm";
import type { CreateChainProposalInput } from "@robinhood-agent/chain-service/proposals";
import type { ChainRpcReadAvailability } from "@robinhood-agent/agent";
import type { ChainExecutionAvailability } from "@robinhood-agent/agent";
import { boundedModelOutput } from "@/lib/chat-request";
export type ChainToolContext = {
  userId: string;
  chainRpcReadAvailability: ChainRpcReadAvailability;
  chainExecutionAvailability: ChainExecutionAvailability;
  walletAddress?: string;
};

const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

type ActionApprovalRequirement = {
  token: `0x${string}`;
  spender: `0x${string}`;
  amount: bigint;
  currentAllowance?: bigint;
  executionPlan?: ExecutionPlan;
  cancelExecutionPlan?: ExecutionPlan;
  source: string;
};

/**
 * Persist an immutable proposal snapshot and return the opaque proposal id.
 * The plan and full economics never leave the server.
 */
async function persistProposal(
  userId: string,
  input: Omit<CreateChainProposalInput, "recipient"> & { recipient?: string },
): Promise<{ proposalId: string; expiresAt: string | null }> {
  const { createChainProposal } = await import("@robinhood-agent/chain-service/proposals");
  const created = await createChainProposal(userId, input);
  return { proposalId: created.proposalId, expiresAt: created.expiresAt?.toISOString() ?? null };
}

async function serializeSwapResult(
  userId: string,
  network: ChainNetwork,
  result: SwapRouterResult,
  taker: `0x${string}`,
  slippageBps?: number,
): Promise<Record<string, unknown>> {
  const { getStockTokenByAddress } = await import("@robinhood-agent/robinhood-chain/stock-tokens");
  const selected = result.selected;
  const quotes = result.quotes.map((quote) => ({
    provider: quote.provider,
    routeKind: quote.routeKind ?? null,
    buyAmount: quote.buyAmount.toString(),
    minimumBuyAmount: quote.minimumBuyAmount?.toString() ?? null,
    gasEstimate: quote.gasEstimate?.toString() ?? null,
    protocolPath: quote.protocolPath,
  }));
  if (!selected) {
    return { quotes, selected: null, chosenReason: result.chosenReason ?? null, failures: result.failures ?? [] };
  }

  const acquiredStockToken = await getStockTokenByAddress(network, selected.buyToken).catch(() => null);
  const quotePayload = {
    sellToken: selected.sellToken,
    buyToken: selected.buyToken,
    sellAmount: selected.sellAmount.toString(),
    buyAmount: selected.buyAmount.toString(),
    minimumBuyAmount: selected.minimumBuyAmount?.toString() ?? null,
    protocolPath: selected.protocolPath,
    routeKind: selected.routeKind ?? null,
  };

  let proposal: { proposalId: string; kind: string; actionClass: string };
  let nextAction: "reset_allowance_then_requote" | "approve_then_requote" | "execute_swap";
  if (selected.approval) {
    const approval = selected.approval;
    const { plan } = approvalExecutionPlan(network, taker, approval);
    const persisted = await persistProposal(userId, {
      chainId: selected.chainId,
      actionClass: "token_approval",
      kind: `approve_${selected.provider}`,
      provider: selected.provider,
      ...(selected.quoteId ? { quoteId: selected.quoteId } : {}),
      ...(selected.expiresAt ? { expiresAt: selected.expiresAt } : {}),
      payload: {
        ...quotePayload,
        prerequisite: "erc20_allowance",
        approvalToken: approval.token,
        spender: approval.spender,
        approvalAmount: approval.amount.toString(),
        requiredApprovalAmount: approval.amount.toString(),
        currentAllowance: approval.currentAllowance?.toString() ?? null,
      },
      plan,
      executionWallet: getAddress(taker),
    });
    proposal = {
      proposalId: persisted.proposalId,
      kind: `approve_${selected.provider}`,
      actionClass: "token_approval",
    };
    nextAction = "approve_then_requote";
  } else {
    if (!selected.executionPlan) {
      return {
        quotes,
        selected: null,
        chosenReason: result.chosenReason ?? null,
        failures: [
          ...(result.failures ?? []),
          {
            provider: selected.provider,
            code: "provider_api_error",
            message: "Selected quote has no executable final plan; request a fresh quote.",
          },
        ],
      };
    }
    const persisted = await persistProposal(userId, {
      chainId: selected.chainId,
      actionClass: "swap",
      kind: `swap_${selected.provider}`,
      provider: selected.provider,
      ...(selected.quoteId ? { quoteId: selected.quoteId } : {}),
      ...(selected.expiresAt ? { expiresAt: selected.expiresAt } : {}),
      payload: quotePayload,
      plan: selected.executionPlan,
      ...(slippageBps !== undefined ? { slippageBps } : {}),
      executionWallet: getAddress(taker),
    });
    proposal = { proposalId: persisted.proposalId, kind: `swap_${selected.provider}`, actionClass: "swap" };
    nextAction = "execute_swap";
  }

  return {
    quotes,
    selected: {
      provider: selected.provider,
      routeKind: selected.routeKind ?? null,
      quoteId: selected.quoteId ?? null,
      expiresAt: selected.expiresAt?.toISOString() ?? null,
      sellToken: selected.sellToken,
      buyToken: selected.buyToken,
      sellAmount: selected.sellAmount.toString(),
      buyAmount: selected.buyAmount.toString(),
      minimumBuyAmount: selected.minimumBuyAmount?.toString() ?? null,
      stockTokenAcquisition: acquiredStockToken
        ? { uid: acquiredStockToken.uid, symbol: acquiredStockToken.symbol, eligibilityRequired: true }
        : null,
      approvalRequired: Boolean(selected.approval),
      nextAction,
      proposal,
    },
    chosenReason: result.chosenReason ?? null,
    failures: result.failures ?? [],
    instruction:
      nextAction === "approve_then_requote"
        ? "Propose this approval unchanged (proposalId). After it confirms, request a fresh swap quote before proposing the swap; never execute the stale pre-approval quote."
        : "The selected proposal is the current swap action. When the user asks to proceed, call proposeChainAction with exactly this proposalId.",
  };
}

function serializeBridgeResult(
  userId: string,
  network: ChainNetwork,
  result: BridgeRouterResult,
  sender: `0x${string}`,
  recipient: `0x${string}`,
): Promise<Record<string, unknown>> {
  return serializeBridgeResultInner(userId, network, result, sender, recipient);
}

async function serializeBridgeResultInner(
  userId: string,
  network: ChainNetwork,
  result: BridgeRouterResult,
  sender: `0x${string}`,
  recipient: `0x${string}`,
): Promise<Record<string, unknown>> {
  const quotes = result.quotes.map((quote) => ({
    provider: quote.provider,
    quoteId: quote.quoteId ?? null,
    expiresAt: quote.expiresAt?.toISOString() ?? null,
    expectedDestinationAmount: quote.expectedDestinationAmount.toString(),
    minimumDestinationAmount: quote.minimumDestinationAmount?.toString() ?? null,
    fees: quote.fees.map((fee) => ({ ...fee, amount: fee.amount.toString() })),
    estimatedDurationSeconds: quote.estimatedDurationSeconds ?? null,
    executable: quote.executable,
  }));
  const selected = result.selected;
  if (!selected) {
    return { quotes, selected: null, chosenReason: result.chosenReason ?? null, failures: result.failures ?? [] };
  }

  const quotePayload = {
    sourceToken: selected.sourceToken,
    destinationToken: selected.destinationToken,
    sourceAmount: selected.sourceAmount.toString(),
    expectedDestinationAmount: selected.expectedDestinationAmount.toString(),
    minimumDestinationAmount: selected.minimumDestinationAmount?.toString() ?? null,
    estimatedDurationSeconds: selected.estimatedDurationSeconds ?? null,
    destinationChainId: selected.destinationChainId,
    recipient,
  };

  let proposal: { proposalId: string; kind: string; actionClass: string } | null = null;
  let nextAction: "reset_allowance_then_requote" | "approve_then_requote" | "execute_bridge" | "external_source";
  if (selected.sourceChainId !== network.id || !selected.executionPlan) {
    // Archer's application-owned execution plane is Robinhood-source-only.
    // Inbound/external quotes are informational and never executable.
    nextAction = "external_source";
  } else if (selected.approval) {
    const approval = selected.approval as ActionApprovalRequirement;
    const { plan } = approvalExecutionPlan(network, sender, approval);
    const persisted = await persistProposal(userId, {
      chainId: selected.sourceChainId,
      actionClass: "token_approval",
      kind: `approve_${selected.provider}_bridge`,
      provider: selected.provider,
      ...(selected.quoteId ? { quoteId: selected.quoteId } : {}),
      ...(selected.expiresAt ? { expiresAt: selected.expiresAt } : {}),
      payload: {
        ...quotePayload,
        prerequisite: "erc20_allowance",
        approvalToken: approval.token,
        spender: approval.spender,
        approvalAmount: approval.amount.toString(),
        requiredApprovalAmount: approval.amount.toString(),
        currentAllowance: approval.currentAllowance?.toString() ?? null,
      },
      plan,
      executionWallet: getAddress(sender),
    });
    proposal = {
      proposalId: persisted.proposalId,
      kind: `approve_${selected.provider}_bridge`,
      actionClass: "token_approval",
    };
    nextAction = "approve_then_requote";
  } else {
    const persisted = await persistProposal(userId, {
      chainId: selected.sourceChainId,
      actionClass: "bridge",
      kind: `bridge_${selected.provider}`,
      provider: selected.provider,
      ...(selected.quoteId ? { quoteId: selected.quoteId } : {}),
      ...(selected.expiresAt ? { expiresAt: selected.expiresAt } : {}),
      payload: quotePayload,
      plan: selected.executionPlan,
      recipient,
      executionWallet: getAddress(sender),
    });
    proposal = { proposalId: persisted.proposalId, kind: `bridge_${selected.provider}`, actionClass: "bridge" };
    nextAction = "execute_bridge";
  }

  return {
    quotes,
    selected: {
      provider: selected.provider,
      quoteId: selected.quoteId ?? null,
      expiresAt: selected.expiresAt?.toISOString() ?? null,
      sourceChainId: selected.sourceChainId,
      destinationChainId: selected.destinationChainId,
      sourceToken: selected.sourceToken,
      destinationToken: selected.destinationToken,
      sourceAmount: selected.sourceAmount.toString(),
      expectedDestinationAmount: selected.expectedDestinationAmount.toString(),
      minimumDestinationAmount: selected.minimumDestinationAmount?.toString() ?? null,
      estimatedDurationSeconds: selected.estimatedDurationSeconds ?? null,
      approvalRequired: Boolean(selected.approval),
      nextAction,
      proposal,
    },
    chosenReason: result.chosenReason ?? null,
    failures: result.failures ?? [],
    instruction:
      nextAction === "approve_then_requote"
        ? "Propose this exact provider-derived approval (proposalId). After it confirms, request a fresh bridge quote before proposing the bridge; never execute stale pre-approval calldata."
        : nextAction === "execute_bridge"
          ? "The selected proposal is the current bridge action. When the user asks to proceed, call proposeChainAction with exactly this proposalId."
          : "This quote starts on another chain. Archer's Robinhood Chain execution surface cannot submit the source-chain transaction; treat the quote as informational only.",
  };
}

/**
 * Build a Morpho proposal snapshot server-side from a market id + economic
 * inputs (via the SDK plan builder). Approval prerequisites are returned as a
 * separate reviewed approval proposal; the action proposal is created only
 * when no approval is required (mirroring the swap approve-then-requote flow).
 * The model never sees Morpho calldata.
 */
async function morphoActionProposal(
  context: ChainToolContext,
  network: ChainNetwork,
  marketId: string,
  action: "supply" | "withdraw" | "borrow" | "repay",
  amountWei: bigint,
  taker: `0x${string}`,
  collateralMarketId?: string,
): Promise<Record<string, unknown>> {
  const { buildMorphoBluePlan, discoverMarketsFromApi, marketParamsFromSummary } =
    await import("@robinhood-agent/robinhood-chain/morpho");
  const markets = await discoverMarketsFromApi(network.id);
  const market = markets.find((item) => item.id === marketId);
  if (!market) return { error: "Market id not found in discovery; call getMorphoMarkets first." };
  const params = marketParamsFromSummary(market);
  const built = await buildMorphoBluePlan(
    network,
    params,
    taker,
    action,
    action === "withdraw" ? { shares: amountWei } : { amount: amountWei },
  );
  const requirement = built.requirements[0];
  if (requirement) {
    const { erc20ApprovePlan } = await import("@robinhood-agent/chain/tokens");
    const approvalPlan = erc20ApprovePlan(
      network,
      taker,
      requirement.token,
      requirement.spender,
      requirement.amount ?? 0n,
    );
    const persisted = await persistProposal(context.userId, {
      chainId: network.id,
      actionClass: "token_approval",
      kind: `approve_morpho_${action}`,
      provider: "morpho",
      payload: {
        marketId,
        action,
        approvalToken: requirement.token,
        spender: requirement.spender,
        approvalAmount: (requirement.amount ?? 0n).toString(),
        requiredApprovalAmount: (requirement.amount ?? 0n).toString(),
        prerequisite: "erc20_allowance",
      },
      plan: approvalPlan,
      executionWallet: getAddress(taker),
    });
    return {
      proposalId: persisted.proposalId,
      expiresAt: persisted.expiresAt,
      action,
      marketId,
      amountWei: amountWei.toString(),
      approvalRequired: true,
      instruction:
        "Propose this approval unchanged. After it confirms, request a fresh Morpho quote before proposing the action.",
    };
  }
  const persisted = await persistProposal(context.userId, {
    chainId: network.id,
    actionClass: "lending",
    kind: `morpho_${action}`,
    provider: "morpho",
    payload: {
      marketId,
      action,
      amountWei: amountWei.toString(),
      loanToken: market.loanToken,
      collateralToken: market.collateralToken,
      ...(collateralMarketId ? { collateralMarketId } : {}),
    },
    plan: built.plan,
    ...(built.expiresAt ? { expiresAt: built.expiresAt } : {}),
    executionWallet: getAddress(taker),
  });
  return {
    proposalId: persisted.proposalId,
    expiresAt: persisted.expiresAt,
    action,
    marketId,
    amountWei: amountWei.toString(),
    approvalRequired: false,
    instruction:
      "The selected proposal is the current Morpho action. When the user asks to proceed, call proposeChainAction with exactly this proposalId.",
  };
}

/**
 * Managed-RPC-dependent chain read tools (§36, §37). Rich read tools plus
 * application-owned proposal/status tools. These capabilities require a
 * managed RPC (wallet balances, arbitrary contract reads, network state).
 * Server-backed Stock Token RHJ/Dexscreener market data is independent and
 * lives in `buildStockTokenMarketTools` (§13). The model never receives a raw
 * execution primitive and never transports calldata: provider/build output is
 * persisted server-side as an immutable ProposalSnapshot and the model only
 * ever references it by opaque `proposalId`. Every side effect is an
 * application-owned intent whose facts are derived server-side.
 */
export function buildChainRpcReadTools(context: ChainToolContext): ToolSet {
  void context.chainRpcReadAvailability;
  const network = robinhoodChainNetwork();
  return {
    getChainNetworkStatus: tool({
      description:
        "Return current Robinhood Chain status: chain id, L2 block height (ArbSys, not the L1-estimated block.number), sequencer health, gas components and bridge state. Use before claiming current chain state.",
      inputSchema: z.object({}),
      execute: async () => {
        const { getChainStatus } = await import("@robinhood-agent/robinhood-chain/status");
        return getChainStatus(network);
      },
    }),
    getWalletEthBalance: tool({
      description:
        "Return the ETH balance of an EVM address on Robinhood Chain. Omit address to use the user's linked primary wallet. Public onchain read; no brokerage connection is required.",
      inputSchema: z.object({ address: addressSchema.optional() }),
      execute: async (input) => {
        const requestedAddress = input.address ?? context.walletAddress;
        if (!requestedAddress) return { error: "No linked wallet address is available for this request." };
        const { getChainClients } = await import("@robinhood-agent/chain/client");
        const address = getAddress(requestedAddress);
        const balance = await getChainClients(network).public.getBalance({ address });
        return { address, chainId: network.id, balanceWei: balance.toString() };
      },
    }),
    getWalletTokenBalances: tool({
      description:
        "Return Stock Token balances for an address (raw token balance, share-equivalent balance, multiplier). Omit address to use the user's linked primary wallet. Distinguish these from brokerage holdings.",
      inputSchema: z.object({ address: addressSchema.optional() }),
      execute: async (input) => {
        const { listStockTokens, readStockTokenPositions } =
          await import("@robinhood-agent/robinhood-chain/stock-tokens");
        const requestedAddress = input.address ?? context.walletAddress;
        if (!requestedAddress) return { error: "No linked wallet address is available for this request." };
        const account = getAddress(requestedAddress);
        const tokens = await listStockTokens(network);
        const positions = await readStockTokenPositions(network, tokens, account);
        return {
          address: account,
          chainId: network.id,
          positions: positions.map((position) => ({
            uid: position.token.uid,
            symbol: position.token.symbol,
            rawBalance: position.rawBalance.toString(),
            shareEquivalent: position.shareEquivalent.toFixed(),
            multiplier: position.multiplier?.toFixed() ?? null,
          })),
        };
      },
      // Balance lists can span many tokens; bound what the model context holds.
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    listStockTokenAssets: tool({
      description:
        "Search a compact page of Stock Tokens from the dynamic registry (uid, symbol, name, multiplier, pending multiplier and canonical deployment address). Omit query to get a small representative page; use query for a symbol/name. Addresses are verified onchain, never ticker look-alikes.",
      inputSchema: z.object({
        query: z.string().trim().min(1).max(64).optional(),
        limit: z.number().int().min(1).max(25).default(10),
      }),
      execute: async (input) => {
        try {
          const { listStockTokens } = await import("@robinhood-agent/robinhood-chain/stock-tokens");
          const tokens = await listStockTokens(network);
          const query = input.query?.toLowerCase();
          const matches = query
            ? tokens.filter(
                (token) => token.symbol.toLowerCase().includes(query) || token.name.toLowerCase().includes(query),
              )
            : tokens;
          return {
            totalMatches: matches.length,
            hasMore: matches.length > input.limit,
            canonicalUsdG: ROBINHOOD_CHAIN_USDG,
            assets: matches.slice(0, input.limit).map((token) => ({
              uid: token.uid,
              symbol: token.symbol,
              name: token.name,
              status: token.status,
              currentMultiplier: token.currentMultiplier?.toFixed() ?? null,
              pendingMultiplier: token.pendingMultiplier?.toFixed() ?? null,
              pendingMultiplierEffectiveAt: token.pendingMultiplierEffectiveAt,
              canonicalAddress: token.canonicalForChain?.(network.id),
            })),
          };
        } catch {
          return { error: "Stock Token assets are temporarily unavailable." };
        }
      },
    }),
    listPendingCorporateActions: tool({
      description: "List pending Stock Token corporate actions (splits, dividends, mergers, redemptions, etc.).",
      inputSchema: z.object({}),
      execute: async () => {
        const { listPendingCorporateActions } = await import("@robinhood-agent/robinhood-chain/stock-tokens");
        return listPendingCorporateActions();
      },
    }),
    listCorporateActions: tool({
      description: "List all Stock Token corporate actions with forward-compatible types.",
      inputSchema: z.object({}),
      execute: async () => {
        const { listCorporateActions } = await import("@robinhood-agent/robinhood-chain/stock-tokens");
        return listCorporateActions();
      },
    }),
    getSwapQuotes: tool({
      description:
        "Quote a Robinhood Chain swap through the Uniswap provider family: Uniswap Trading API and direct Uniswap v2/v3/v4 AMM routes (AMM deployments resolved from the official chain registry). gasless=true uses the UniswapX signed-intent route. Provider allowance requirements return an approval proposal automatically; after approval, re-quote before proposing the swap. Robinhood Stock Tokens are REJECTED here — use getStockTokenSwapQuotes. Returns a proposalId (never calldata) to pass to proposeChainAction when the user asks to proceed.",
      inputSchema: z.object({
        sellToken: addressSchema,
        buyToken: addressSchema,
        sellAmount: z.string().regex(/^\d+$/, "amount in base units"),
        taker: addressSchema.optional(),
        slippageBps: z.number().int().min(0).max(10_000).optional(),
        provider: z.enum(["best", "uniswap", "uniswapx"]).optional(),
        gasless: z.boolean().optional(),
      }),
      execute: async (input) => {
        const { getStockTokenByAddress } = await import("@robinhood-agent/robinhood-chain/stock-tokens");
        const { resolveUniswapDeploymentsFromRegistry } = await import("@robinhood-agent/robinhood-chain/registry");
        const { quoteSwaps } = await import("@robinhood-agent/robinhood-chain/swap/router");
        const taker = await resolveActingWallet(context, input.taker);
        if (!taker) return { error: "No linked wallet address is available for this quote." };
        const sellToken = getAddress(input.sellToken);
        const buyToken = getAddress(input.buyToken);
        const [sellStockToken, buyStockToken] = await Promise.all([
          getStockTokenByAddress(network, sellToken).catch(() => null),
          getStockTokenByAddress(network, buyToken).catch(() => null),
        ]);
        // The generic route REJECTS every verified Robinhood Stock Token;
        // canonical Stock Token routing belongs to the dedicated domain
        // service only (status/halt/freshness/eligibility enforcement).
        if (sellStockToken || buyStockToken) {
          return {
            error:
              "Robinhood Stock Tokens are canonical RWA assets and must be routed through getStockTokenSwapQuotes so the RHJ deployment, trading halt, USDG pairing, eligibility and RHJ quote freshness and trading status are verified. The generic swap path rejects Stock Tokens by design.",
            canonicalUsdG: ROBINHOOD_CHAIN_USDG,
            detectedStockToken: (sellStockToken ?? buyStockToken)?.symbol ?? null,
          };
        }
        const providerImpliesGasless = input.provider === "uniswapx";
        const ammDeployment = resolveUniswapDeploymentsFromRegistry(network.id);
        const result = await quoteSwaps(
          network,
          {
            chainId: network.id,
            sellToken,
            buyToken,
            sellAmount: BigInt(input.sellAmount),
            taker: getAddress(taker),
            ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
            ...(input.provider ? { provider: input.provider } : {}),
            ...(input.gasless !== undefined || providerImpliesGasless
              ? { gasless: providerImpliesGasless || input.gasless === true }
              : {}),
          },
          { ammDeployment },
        );
        return serializeSwapResult(context.userId, network, result, getAddress(taker), input.slippageBps);
      },
      // Swap result bundles (provider quotes + execution plans) can be large.
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    getStockTokenSwapQuotes: tool({
      description:
        "Robinhood-native Stock Token swap quote. Resolve the canonical Stock Token from RHJ, reject unverified/look-alike deployments and active trading halts, and route BUY as USDG→Stock Token or SELL as Stock Token→USDG. sellAmount is a human decimal amount of the source asset (for BUY, USDG; for SELL, the Stock Token), converted using live ERC-20 decimals. Use this for ALL Stock Token trading; the generic swap path rejects Stock Tokens. Quotes the Uniswap provider family (Trading API, UniswapX intent and direct v2/v3/v4 AMM routes) and selects the best executable route. Returns a proposalId (never calldata).",
      inputSchema: z.object({
        symbol: z.string().min(1).max(32),
        side: z.enum(["buy", "sell"]),
        sellAmount: z.string().regex(/^\d+(?:\.\d+)?$/, "human decimal source amount"),
        taker: addressSchema.optional(),
        slippageBps: z.number().int().min(0).max(10_000).optional(),
        gasless: z.boolean().optional(),
      }),
      execute: async (input) => {
        const { quoteStockTokenTrade, TerminalTradeError } =
          await import("@robinhood-agent/chain-service/stock-token-trading");
        const taker = await resolveActingWallet(context, input.taker);
        if (!taker) return { error: "No linked wallet address is available for this quote." };
        const quote = await quoteStockTokenTrade({
          userId: context.userId,
          network,
          assetLookup: { symbol: input.symbol },
          side: input.side,
          inputAmount: input.sellAmount,
          ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
          ...(input.gasless !== undefined ? { gasless: input.gasless } : {}),
          walletAddress: getAddress(taker),
        }).catch((error: unknown) => {
          if (error instanceof TerminalTradeError) {
            return { domainError: { code: error.code, message: error.message } };
          }
          throw error;
        });
        if (quote && "domainError" in quote) {
          return { error: quote.domainError.message };
        }
        const selected = quote.routerResult.selected;
        const selectedAction = quote.selectedAction;
        return {
          robinhoodRouting: {
            symbol: quote.asset.symbol,
            uid: quote.asset.uid,
            side: quote.side,
            stockToken: quote.asset.tokenAddress,
            usdG: ROBINHOOD_CHAIN_USDG,
            sourceToken: quote.sourceToken,
            sourceDecimals: quote.sourceDecimals,
            sellAmountHuman: quote.inputAmountHuman,
            sellAmountBaseUnits: quote.inputAmount.toString(),
            pairing: "Stock Token ↔ USDG",
            routingPolicy: "canonical_robinhood_stock_token_usdg",
            stockTokenStatus: quote.asset.status,
            underlyingEquityBid: quote.reference.underlying.bidUsd,
            underlyingEquityAsk: quote.reference.underlying.askUsd,
            rhjGeneratedAt: quote.reference.underlying.generatedAt,
            rhjIsTradingHalt: quote.reference.underlying.isTradingHalt,
            priceSemantics: "rhj_raw_underlying_equity",
          },
          quotes: quote.routerResult.quotes.map((item) => ({
            provider: item.provider,
            routeKind: item.routeKind ?? null,
            buyAmount: item.buyAmount.toString(),
            minimumBuyAmount: item.minimumBuyAmount?.toString() ?? null,
            gasEstimate: item.gasEstimate?.toString() ?? null,
            protocolPath: item.protocolPath,
          })),
          selected: selected
            ? {
                provider: selected.provider,
                routeKind: selected.routeKind ?? null,
                quoteId: selected.quoteId ?? null,
                expiresAt: selected.expiresAt?.toISOString() ?? null,
                sellToken: selected.sellToken,
                buyToken: selected.buyToken,
                sellAmount: selected.sellAmount.toString(),
                buyAmount: selected.buyAmount.toString(),
                minimumBuyAmount: selected.minimumBuyAmount?.toString() ?? null,
                stockTokenAcquisition:
                  quote.side === "buy"
                    ? { uid: quote.asset.uid, symbol: quote.asset.symbol, eligibilityRequired: true }
                    : null,
                approvalRequired: Boolean(selected.approval),
                nextAction: selectedAction?.nextAction ?? "execute_swap",
                proposal: selectedAction ? selectedAction.proposal : null,
              }
            : null,
          chosenReason: quote.routerResult.chosenReason ?? null,
          failures: quote.routerResult.failures ?? [],
          instruction:
            selectedAction?.nextAction === "approve_then_requote"
              ? "Propose this approval unchanged (proposalId). After it confirms, request a fresh swap quote before proposing the swap; never execute the stale pre-approval quote."
              : selectedAction?.nextAction === "reset_allowance_then_requote"
                ? "Propose this allowance-reset approval unchanged (proposalId). After it confirms, request a fresh swap quote before proposing the swap; never execute stale pre-approval calldata."
                : "The selected proposal is the current swap action. When the user asks to proceed, call proposeChainAction with exactly this proposalId.",
        };
      },
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    getBridgeQuotes: tool({
      description:
        "Quote a bridge from Robinhood Chain (4663) to another chain across supported canonical/fast surfaces (Arbitrum canonical, Across Swap API, LI.FI, Relay v2, CCIP when a verified lane is available). Only Robinhood-source quotes are executable; other source chains return informational quotes with no proposal. Provider-derived ERC-20 allowances are returned as a reviewed token_approval proposal prerequisite. Re-quote after every approval and never execute stale pre-approval bridge calldata.",
      inputSchema: z.object({
        sourceChainId: z.number().int(),
        destinationChainId: z.number().int(),
        sourceToken: addressSchema,
        destinationToken: addressSchema,
        amount: z.string().regex(/^\d+$/),
        sender: addressSchema.optional(),
        recipient: addressSchema.optional(),
      }),
      execute: async (input) => {
        const [{ fastBridgeProviders }, { quoteBridges }] = await Promise.all([
          import("@robinhood-agent/robinhood-chain/bridge/adapters"),
          import("@robinhood-agent/robinhood-chain/bridge/router"),
        ]);
        const sender = (await resolveActingWallet(context, input.sender)) ?? undefined;
        const recipient = input.recipient ?? sender;
        if (!sender || !recipient) return { error: "No linked wallet address is available for this quote." };
        const result = await quoteBridges(
          fastBridgeProviders(),
          {
            sourceChainId: input.sourceChainId,
            destinationChainId: input.destinationChainId,
            sourceToken: getAddress(input.sourceToken),
            destinationToken: getAddress(input.destinationToken),
            amount: BigInt(input.amount),
            sender: getAddress(sender),
            recipient: getAddress(recipient),
          },
          { highValue: false },
        );
        return serializeBridgeResult(context.userId, network, result, getAddress(sender), getAddress(recipient));
      },
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    getMorphoSupplyQuote: tool({
      description:
        "Quote a Morpho Blue supply on Robinhood Chain from a market id (getMorphoMarkets). amountWei is the loan-token amount in base units. Returns a proposalId for proposeChainAction when the user asks to proceed; an ERC-20 approval prerequisite returns its own reviewed approval proposal first. The server builds the exact plan.",
      inputSchema: z.object({ marketId: z.string().min(1), amountWei: z.string().regex(/^\d+$/) }),
      execute: async (input) => {
        const taker = await resolveActingWallet(context);
        if (!taker) return { error: "No linked wallet address is available." };
        return morphoActionProposal(
          context,
          network,
          input.marketId,
          "supply",
          BigInt(input.amountWei),
          getAddress(taker),
        );
      },
    }),
    getMorphoWithdrawQuote: tool({
      description:
        "Quote a Morpho Blue withdraw on Robinhood Chain from a market id. sharesWei is the withdraw amount in market shares (base units). Returns a proposalId for proposeChainAction when the user asks to proceed. The server builds the exact plan.",
      inputSchema: z.object({ marketId: z.string().min(1), sharesWei: z.string().regex(/^\d+$/) }),
      execute: async (input) => {
        const taker = await resolveActingWallet(context);
        if (!taker) return { error: "No linked wallet address is available." };
        return morphoActionProposal(
          context,
          network,
          input.marketId,
          "withdraw",
          BigInt(input.sharesWei),
          getAddress(taker),
        );
      },
    }),
    getMorphoBorrowQuote: tool({
      description:
        "Quote a Morpho Blue borrow on Robinhood Chain from a market id. amountWei is the loan-token borrow amount in base units. Returns a proposalId for proposeChainAction when the user asks to proceed. The server builds the exact plan.",
      inputSchema: z.object({ marketId: z.string().min(1), amountWei: z.string().regex(/^\d+$/) }),
      execute: async (input) => {
        const taker = await resolveActingWallet(context);
        if (!taker) return { error: "No linked wallet address is available." };
        return morphoActionProposal(
          context,
          network,
          input.marketId,
          "borrow",
          BigInt(input.amountWei),
          getAddress(taker),
        );
      },
    }),
    getMorphoRepayQuote: tool({
      description:
        "Quote a Morpho Blue repay on Robinhood Chain from a market id. amountWei is the loan-token repay amount in base units. Returns a proposalId for proposeChainAction when the user asks to proceed. The server builds the exact plan.",
      inputSchema: z.object({ marketId: z.string().min(1), amountWei: z.string().regex(/^\d+$/) }),
      execute: async (input) => {
        const taker = await resolveActingWallet(context);
        if (!taker) return { error: "No linked wallet address is available." };
        return morphoActionProposal(
          context,
          network,
          input.marketId,
          "repay",
          BigInt(input.amountWei),
          getAddress(taker),
        );
      },
    }),
    getMorphoMarkets: tool({
      description:
        "Discover Morpho Blue markets on Robinhood Chain (analytics via the Morpho API; critical state is always re-verified onchain). Market ids from this list can be used with getMorphoMarketState / getMorphoPosition.",
      inputSchema: z.object({}),
      execute: async () => {
        const { discoverMarketsFromApi } = await import("@robinhood-agent/robinhood-chain/morpho");
        const markets = await discoverMarketsFromApi(network.id);
        return {
          chainId: network.id,
          endpoint: "market_discovery",
          markets: markets.map((market) => ({
            id: market.id,
            loanToken: market.loanToken,
            collateralToken: market.collateralToken,
            lltv: market.lltv.toString(),
            supplyApy: market.supplyApy ?? null,
            borrowApy: market.borrowApy ?? null,
            utilization: market.utilization ?? null,
          })),
          note: "Market discovery is analytics-only; approval and economics are derived server-side from the application proposal pipeline.",
        };
      },
      // Market discovery lists can be long; bound the model view.
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    getMorphoMarketState: tool({
      description:
        "Read the current onchain state of one Morpho Blue market (totals, utilization, price) from the market id returned by getMorphoMarkets.",
      inputSchema: z.object({ marketId: z.string().min(1) }),
      execute: async (input) => {
        const { discoverMarketsFromApi, marketParamsFromSummary, readMarketState } =
          await import("@robinhood-agent/robinhood-chain/morpho");
        const markets = await discoverMarketsFromApi(network.id);
        const market = markets.find((item) => item.id === input.marketId);
        if (!market) return { error: "Market id not found in discovery; call getMorphoMarkets first." };
        const params = marketParamsFromSummary(market);
        const state = await readMarketState(network, params);
        return { marketId: market.id, state: serializeRead(state) };
      },
    }),
    getMorphoPosition: tool({
      description:
        "Read a user's position in one Morpho Blue market (supplied/collateral/borrowed amounts, health factor). Omit address to use the linked wallet.",
      inputSchema: z.object({ marketId: z.string().min(1), address: addressSchema.optional() }),
      execute: async (input) => {
        const { discoverMarketsFromApi, marketParamsFromSummary, readPositionState } =
          await import("@robinhood-agent/robinhood-chain/morpho");
        const accountAddress = input.address ?? context.walletAddress;
        if (!accountAddress) return { error: "No wallet address is available for this read." };
        const markets = await discoverMarketsFromApi(network.id);
        const market = markets.find((item) => item.id === input.marketId);
        if (!market) return { error: "Market id not found in discovery; call getMorphoMarkets first." };
        const params = marketParamsFromSummary(market);
        const state = await readPositionState(network, params, getAddress(accountAddress));
        return { marketId: market.id, address: getAddress(accountAddress), position: serializeRead(state) };
      },
    }),
    getPerpsMarkets: tool({
      description:
        "List perpetual markets from the enabled perps provider (Lighter or Arcus). Read-only; order quoting requires the provider's orders capability.",
      inputSchema: z.object({ provider: z.enum(["lighter", "arcus"]).default("lighter") }),
      execute: async (input) => {
        const { arcusAdapter, lighterAdapter } = await import("@robinhood-agent/robinhood-chain/perps");
        const adapter = input.provider === "lighter" ? lighterAdapter : arcusAdapter;
        const capabilities = await adapter.capabilities();
        if (!capabilities.enabled || capabilities.markets !== true) {
          return { markets: [], capabilities, message: `${input.provider} market reads are not available.` };
        }
        const markets = await adapter.listMarkets();
        return { provider: input.provider, markets, capabilities };
      },
    }),
    getPerpsAccount: tool({
      description:
        "Read a perpetuals account state (margin, positions, liquidation prices) from the enabled perps provider. Omit address to use the linked wallet.",
      inputSchema: z.object({
        provider: z.enum(["lighter", "arcus"]).default("lighter"),
        address: addressSchema.optional(),
      }),
      execute: async (input) => {
        const { arcusAdapter, lighterAdapter } = await import("@robinhood-agent/robinhood-chain/perps");
        const accountAddress = input.address ?? context.walletAddress;
        if (!accountAddress) return { error: "No wallet address is available for this read." };
        const adapter = input.provider === "lighter" ? lighterAdapter : arcusAdapter;
        const capabilities = await adapter.capabilities();
        if (!capabilities.enabled || capabilities.positions !== true) {
          return { error: `${input.provider} account reads are not available.`, capabilities };
        }
        const account = await adapter.getAccountState(getAddress(accountAddress));
        return { provider: input.provider, address: getAddress(accountAddress), account: serializeRead(account) };
      },
    }),
    readVerifiedContract: tool({
      description:
        "ABI-backed read against a contract VERIFIED in Archer's contract registry (registry id lookup). View functions only. For contracts not in the registry, use readUnverifiedContract with explicit provenance.",
      inputSchema: z.object({
        registryId: z.string().uuid(),
        functionName: z.string().min(1),
        args: z.array(z.unknown()).optional(),
      }),
      execute: async (input) => {
        const entry = (
          await db
            .select()
            .from(schema.chainContractRegistryEntry)
            .where(
              and(
                eq(schema.chainContractRegistryEntry.id, input.registryId),
                eq(schema.chainContractRegistryEntry.chainId, network.id),
              ),
            )
            .limit(1)
        )[0];
        if (!entry) return { error: "No verified registry entry with that id on this chain." };
        if (!entry.abi) return { error: "The verified registry entry has no stored ABI." };
        const { readContract } = await import("@robinhood-agent/chain/contract");
        const result = await readContract(network, {
          address: getAddress(entry.address),
          abi: entry.abi as never,
          functionName: input.functionName,
          ...(input.args ? { args: input.args } : {}),
        });
        return {
          registryId: entry.id,
          contractName: entry.contractName,
          protocol: entry.protocol,
          result: serializeRead(result),
        };
      },
    }),
    readUnverifiedContract: tool({
      description:
        "UNVERIFIED ABI-backed read against an arbitrary address. The contract is not registry-verified; results are informational only and can never feed autonomous execution. Bounded ABI (≤ 8 functions) and no write simulation.",
      inputSchema: z.object({
        address: addressSchema,
        functionName: z.string().min(1),
        args: z.array(z.unknown()).optional(),
        abi: z.array(z.unknown()).max(8),
      }),
      execute: async (input) => {
        const { readContract } = await import("@robinhood-agent/chain/contract");
        const result = await readContract(network, {
          address: getAddress(input.address),
          abi: input.abi as never,
          functionName: input.functionName,
          ...(input.args ? { args: input.args } : {}),
        });
        return {
          verified: false,
          provenance: "caller-supplied ABI, unverified contract",
          result: serializeRead(result),
        };
      },
    }),
  };
}

function serializeRead(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializeRead);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, serializeRead(item)]),
    );
  }
  return value;
}

/** Resolve the acting wallet address for this run (capability-aware). */
async function resolveActingWallet(context: ChainToolContext, preferred?: string): Promise<string | null> {
  if (preferred) return preferred;
  if (context.walletAddress) return context.walletAddress;
  try {
    const { resolveExecutionCapability } = await import("@robinhood-agent/chain-service/capability");
    const capability = await resolveExecutionCapability(context.userId, robinhoodChainNetwork().id);
    return capability.walletAddress ?? null;
  } catch {
    return null;
  }
}

/**
 * Application-owned chain tools (§37): status, pending approvals, proposal
 * and action status. The model can read/quote/propose but never signs,
 * broadcasts or delegates. `proposeChainAction` accepts ONLY an opaque
 * proposal id; every plan, fact and policy input is derived server-side.
 */
export function buildChainApplicationTools(context: ChainToolContext): ToolSet {
  const network = robinhoodChainNetwork();
  return {
    chainConnectionStatus: tool({
      description:
        "Return managed-RPC read availability and whether Chain execution requires the user's wallet signature. Independent of the Robinhood brokerage connection and server-backed Stock Token market data.",
      inputSchema: z.object({}),
      execute: async () => {
        const { resolveExecutionCapability } = await import("@robinhood-agent/chain-service/capability");
        const capability = await resolveExecutionCapability(context.userId, network.id).catch(() => null);
        const state = capability?.state ?? "temporarily_unavailable";
        return {
          rpcRead: {
            status: context.chainRpcReadAvailability,
            message:
              context.chainRpcReadAvailability === "available"
                ? "Managed-RPC-dependent Robinhood Chain reads are available."
                : "Managed-RPC-dependent Robinhood Chain reads are temporarily unavailable. Server-backed Stock Token RHJ/Dexscreener market data is independent and may still be available.",
          },
          execution: {
            status: state,
            walletAddress: capability?.walletAddress ?? null,
            message:
              state === "wallet_signature_required"
                ? "Execution requires the user's wallet signature."
                : state === "delegated_session_unavailable"
                  ? "Delegated execution is unavailable. Link an external wallet to sign actions."
                  : state === "temporarily_unavailable"
                    ? "Execution wallet status is temporarily unavailable."
                    : "No execution wallet is connected; side effects will require one.",
          },
        };
      },
    }),
    listPendingChainApprovals: tool({
      description:
        "List the user's Robinhood Chain action intents awaiting approval. Use when the user asks what onchain actions need their approval.",
      inputSchema: z.object({}),
      execute: async () => {
        const { listPendingChainApprovals } = await import("@robinhood-agent/chain-service/intents");
        const rows = await listPendingChainApprovals(context.userId);
        return rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          actionClass: row.actionClass,
          chainId: row.chainId,
          expiresAt: row.approvalExpiresAt?.toISOString() ?? null,
        }));
      },
    }),
    getChainActionStatus: tool({
      description:
        "Return the status of one chain action intent (draft, awaiting approval, approved, submitted, soft confirmed, posted to Ethereum, finalized, reverted, ...).",
      inputSchema: z.object({ intentId: z.string().uuid() }),
      execute: async (input) => {
        const { getChainActionIntent } = await import("@robinhood-agent/chain-service/intents");
        const intent = await getChainActionIntent(context.userId, input.intentId);
        if (!intent) return { error: "Chain action was not found" };
        return {
          id: intent.id,
          kind: intent.kind,
          status: intent.status,
          txHash: intent.txHash,
          userOpHash: intent.userOpHash,
          submittedAt: intent.submittedAt?.toISOString() ?? null,
          softConfirmedAt: intent.softConfirmedAt?.toISOString() ?? null,
          postedToL1At: intent.postedToL1At?.toISOString() ?? null,
          finalizedAt: intent.finalizedAt?.toISOString() ?? null,
          error: intent.errorMessage,
        };
      },
    }),
    findWorkspaceCommunityTokens: tool({
      description:
        "Find community ERC-20s created through Archer in this workspace by exact contract address, local name, or symbol. Every result is factory-attested but issuer-unverified and is never a Robinhood Stock Token or official Robinhood asset.",
      inputSchema: z.object({ query: z.string().trim().min(1).max(100) }).strict(),
      execute: async (input) => {
        const { findWorkspaceCommunityTokens } = await import("@robinhood-agent/chain-service");
        const assets = await findWorkspaceCommunityTokens(context.userId, input.query);
        return { query: input.query, assets };
      },
    }),
    prepare_robinhood_chain_token_launch: tool({
      description:
        "Prepare (but never sign or broadcast) a Uniswap Instant Launch community ERC-20 on Robinhood Chain. With no strategyAddress, creatorFeesEnabled selects one of the two convenient canonical presets. A supplied strategyAddress selects any deployed, bytecode-attested compatible InstantLaunchStrategy, including a user-deployed FeeSplitter with arbitrary contract-valid native/token fee shares, callback choices, beneficiary vault, and opening tick. Pass token strings, optional metadata bytes, and an optional CREATE2 salt exactly as the user selected. Explain the exact economics returned by preparation, the unverified/non-official status, immediate bot access, uncertain demand and fee income, permanent strategy custody, and irreversibility; do not assume the canonical 40/0 preset applies to a custom strategy. Returns a critical-risk review artifact and stops for user confirmation.",
      inputSchema: z
        .object({
          clientRequestId: z.string().uuid().optional().describe("Stable retry UUID. Omit on the first preparation."),
          name: z.string().describe("Exact token name passed to the selected factory."),
          symbol: z.string().describe("Exact token symbol passed to the selected factory."),
          description: z.string().optional(),
          website: z.string().optional(),
          imageUri: z.string().optional(),
          metadataExtraData: z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/).optional(),
          userSalt: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
          strategyAddress: addressSchema
            .optional()
            .describe("Optional deployed compatible strategy. Omit to use a canonical fees-on/off preset."),
          creatorFeesEnabled: z
            .boolean()
            .default(false)
            .describe("When strategyAddress is omitted, select the canonical fees-on rather than fees-off preset."),
          feeBeneficiary: addressSchema
            .optional()
            .describe("Beneficiary encoded into strategy config. Omit to use the linked launch wallet."),
        })
        .strict(),
      execute: async (input) => {
        try {
          const { prepareTokenLaunch } = await import("@robinhood-agent/chain-service");
          return await prepareTokenLaunch(context.userId, {
            clientRequestId: input.clientRequestId ?? crypto.randomUUID(),
            name: input.name,
            symbol: input.symbol,
            description: input.description ?? "",
            website: input.website ?? "",
            image: input.imageUri ?? "",
            metadataExtraData: (input.metadataExtraData ?? "0x") as Hex,
            creatorFeesEnabled: input.creatorFeesEnabled,
            ...(input.userSalt ? { userSalt: input.userSalt as Hex } : {}),
            ...(input.strategyAddress ? { strategyAddress: getAddress(input.strategyAddress) } : {}),
            ...(input.feeBeneficiary ? { feeBeneficiary: getAddress(input.feeBeneficiary) } : {}),
            source: "chat",
          });
        } catch (error) {
          if (error instanceof Error && "code" in error) {
            return { error: error.message, code: String(error.code), prepared: false };
          }
          throw error;
        }
      },
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    get_token_launch_status: tool({
      description:
        "Read the durable, RPC-backed status of a token launch by launchId. Use after wallet submission; never infer confirmation or finality from elapsed time.",
      inputSchema: z.object({ launchId: z.string().uuid() }).strict(),
      execute: async (input) => {
        try {
          const { getTokenLaunchStatus } = await import("@robinhood-agent/chain-service");
          return await getTokenLaunchStatus(context.userId, input.launchId);
        } catch (error) {
          if (error instanceof Error && "code" in error) return { error: error.message, code: String(error.code) };
          throw error;
        }
      },
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    cancel_token_launch_draft: tool({
      description:
        "Cancel an owned token-launch draft before a matching transaction is submitted. This never cancels or reverses an on-chain transaction.",
      inputSchema: z.object({ launchId: z.string().uuid() }).strict(),
      execute: async (input) => {
        try {
          const { cancelTokenLaunchDraft } = await import("@robinhood-agent/chain-service");
          return await cancelTokenLaunchDraft(context.userId, input.launchId);
        } catch (error) {
          if (error instanceof Error && "code" in error) return { error: error.message, code: String(error.code) };
          throw error;
        }
      },
      toModelOutput: ({ output }) => boundedModelOutput(output),
    }),
    proposeChainAction: tool({
      description:
        "Create and deterministically prepare a concrete Robinhood Chain action from an opaque proposalId returned by a quote tool (getSwapQuotes / getStockTokenSwapQuotes / getBridgeQuotes) or a transfer tool (transferNative / transferErc20). Invoke this in the same response whenever the user explicitly asks to proceed with a concrete action. This never signs, opens a wallet, or broadcasts. The server derives the exact plan, economics, eligibility and policy facts from the immutable proposal snapshot. For transfers, call the transfer tool first to obtain a proposalId.",
      inputSchema: z.object({
        proposalId: z
          .string()
          .uuid()
          .describe("The opaque proposal id returned by the quote/transfer tool. Never construct calldata yourself."),
      }),
      execute: async (input) => {
        const { resolveExecutionCapability } = await import("@robinhood-agent/chain-service/capability");
        const { createChainActionIntentFromProposal, prepareChainAction } =
          await import("@robinhood-agent/chain-service/intents");
        const capability = await resolveExecutionCapability(context.userId, network.id);
        const executionAccountAddress = capability.walletAddress;
        if (!executionAccountAddress) {
          return { error: capability.state === "delegated_session_unavailable"
            ? "Delegated execution is unavailable. Link an external wallet in Settings first."
            : "No execution wallet is available. Link a wallet in Settings first." };
        }
        const intentInput: Parameters<typeof createChainActionIntentFromProposal>[2] = {
          chainId: network.id,
          actionClass: "transfer",
          kind: "proposal",
          executionAccountAddress,
          source: "chat",
          correlationId: crypto.randomUUID(),
        };
        if (capability.executionAccountId) intentInput.executionAccountId = capability.executionAccountId;
        const intent = await createChainActionIntentFromProposal(context.userId, input.proposalId, intentInput);
        const prepared = await prepareChainAction(context.userId, intent.id, {
          network,
          executionAccountAddress,
        });
        return {
          id: prepared.intent.id,
          status: prepared.status,
          digest: prepared.digest ?? null,
          approvalExpiresAt: prepared.intent.approvalExpiresAt?.toISOString() ?? null,
          denial: prepared.denial ?? null,
          message:
            prepared.status === "awaiting_approval"
              ? "The chain action is ready in the review card. The user must click Approve & open wallet; it has not been signed or submitted and no wallet prompt has opened yet."
              : prepared.status === "eligibility_denied" || prepared.status === "policy_denied"
                ? "The chain action was blocked by eligibility or policy and was not prepared."
                : "The chain action is blocked and was not prepared.",
        };
      },
    }),
    transferNative: tool({
      description:
        "Build a native ETH transfer proposal on Robinhood Chain. Returns a proposalId for proposeChainAction when the user asks to proceed. The server constructs the exact transaction; the model never supplies calldata.",
      inputSchema: z.object({
        recipient: addressSchema,
        amountWei: z.string().regex(/^\d+$/, "amount in wei"),
      }),
      execute: async (input) => {
        const taker = await resolveActingWallet(context);
        if (!taker) return { error: "No linked wallet address is available." };
        const plan = nativeTransferPlan(
          network,
          getAddress(taker),
          getAddress(input.recipient),
          BigInt(input.amountWei),
        );
        const persisted = await persistProposal(context.userId, {
          chainId: network.id,
          actionClass: "transfer",
          kind: "native_transfer",
          provider: "application",
          payload: { recipient: getAddress(input.recipient), amountWei: input.amountWei, token: "native" },
          plan,
          recipient: getAddress(input.recipient),
          executionWallet: getAddress(taker),
        });
        return {
          proposalId: persisted.proposalId,
          expiresAt: persisted.expiresAt,
          summary: { kind: "native_transfer", recipient: getAddress(input.recipient), amountWei: input.amountWei },
        };
      },
    }),
    transferErc20: tool({
      description:
        "Build an ERC-20 transfer proposal on Robinhood Chain. Returns a proposalId for proposeChainAction when the user asks to proceed. The server constructs the exact transaction; the model never supplies calldata.",
      inputSchema: z.object({
        token: addressSchema,
        recipient: addressSchema,
        amountWei: z.string().regex(/^\d+$/, "amount in token base units"),
      }),
      execute: async (input) => {
        const taker = await resolveActingWallet(context);
        if (!taker) return { error: "No linked wallet address is available." };
        const plan = erc20TransferPlan(
          network,
          getAddress(taker),
          getAddress(input.token),
          getAddress(input.recipient),
          BigInt(input.amountWei),
        );
        const persisted = await persistProposal(context.userId, {
          chainId: network.id,
          actionClass: "transfer",
          kind: "erc20_transfer",
          provider: "application",
          payload: {
            token: getAddress(input.token),
            recipient: getAddress(input.recipient),
            amountWei: input.amountWei,
          },
          plan,
          recipient: getAddress(input.recipient),
          executionWallet: getAddress(taker),
        });
        return {
          proposalId: persisted.proposalId,
          expiresAt: persisted.expiresAt,
          summary: {
            kind: "erc20_transfer",
            token: getAddress(input.token),
            recipient: getAddress(input.recipient),
            amountWei: input.amountWei,
          },
        };
      },
    }),
  };
}

function approvalExecutionPlan(
  network: ChainNetwork,
  taker: `0x${string}`,
  approval: ActionApprovalRequirement,
): { plan: ExecutionPlan; resetsAllowance: boolean } {
  // Keep provider-derived allowances as two separately reviewed wallet
  // actions when a reset is required: reset -> re-quote -> approve ->
  // re-quote -> swap.
  if (approval.cancelExecutionPlan) {
    return { plan: approval.cancelExecutionPlan, resetsAllowance: true };
  }
  return {
    plan: approval.executionPlan ?? erc20ApprovePlan(network, taker, approval.token, approval.spender, approval.amount),
    resetsAllowance: false,
  };
}

export { and, eq, isAddress, readErc20Balance };
