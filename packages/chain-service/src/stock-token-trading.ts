import { z } from "zod";
/**
 * Stock Token trading domain (§30, §106 of the Terminal spec). The single
 * implementation of the Stock Token execution policy shared by the agent
 * adapter (`apps/web/src/lib/chain-tools.ts`) and the Terminal BFF
 * (`/api/terminal/quote`):
 *
 *   canonical RHJ asset resolution (UID/symbol/address)
 *   asset-active policy
 *   RHJ trading-halt policy
 *   canonical Robinhood Chain (4663) deployment resolution
 *   USDG ↔ Stock Token pair policy
 *   live ERC-20 decimal conversion (never JS floats)
 *   provider quote handling through quoteSwaps
 *   approval / allowance-reset prerequisite proposals
 *   eligibility metadata + terminal capability model
 *   fresh-quote-after-approval instructions
 *
 * There must be exactly ONE implementation of each of these rules. The
 * low-level provider adapters stay in `packages/robinhood-chain/src/swap`;
 * this module owns business/execution policy; the web layer owns agent + BFF
 * presentation.
 */
import { getAddress, parseUnits, type Address } from "viem";
import { erc20ApprovePlan, readErc20Balance, readTokenMetadata } from "@robinhood-agent/chain/tokens";
import { getChainClients } from "@robinhood-agent/chain/client";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import { getEnv } from "@robinhood-agent/config";
import {
  getRhjUnderlyingQuote,
  getStockToken,
  getStockTokenByAddress,
  getStockTokenByUid,
  quoteSwaps,
  ROBINHOOD_CHAIN_USDG,
  type SwapApprovalRequirement,
  type SwapProviderFailure,
  type SwapQuote,
  type SwapRouterResult,
} from "@robinhood-agent/robinhood-chain";
import { decimal } from "@robinhood-agent/shared";
import type { StockTokenTerminalCapability } from "@robinhood-agent/shared";
import type { ExecutionPlan } from "@robinhood-agent/chain";
import { createChainProposal } from "./proposals.js";
import { evaluateEligibility } from "./eligibility.js";
import { isRhjQuoteFresh } from "./stock-token-rhj-prices.js";

export type StockTokenTradeSide = "buy" | "sell";

/** Terminal-facing typed failure taxonomy (§45). Never leak provider internals. */
export type TerminalTradeErrorCode =
  | "asset_not_found"
  | "asset_inactive"
  | "asset_halted"
  | "asset_not_canonical"
  | "eligibility_unverified"
  | "eligibility_denied"
  | "terms_required"
  | "sell_only"
  | "wallet_not_connected"
  | "wallet_mismatch"
  | "wrong_chain"
  | "invalid_amount"
  | "insufficient_balance"
  | "insufficient_gas"
  | "quote_expired"
  | "provider_rate_limited"
  | "provider_authentication_failed"
  | "provider_unavailable"
  | "provider_invalid_response"
  | "provider_unsupported_flow"
  | "no_liquidity"
  | "no_executable_route"
  | "approval_required"
  | "allowance_reset_required"
  | "simulation_failed"
  | "user_rejected"
  | "transaction_reverted"
  | "reconciliation_unknown"
  | "terminal_disabled"
  | "quote_requires_approval"
  | "internal_error";

const CUSTOMER_MESSAGES: Record<TerminalTradeErrorCode, string> = {
  asset_not_found: "This Stock Token could not be resolved from Robinhood's canonical registry.",
  asset_inactive: "This Stock Token is inactive and cannot be traded.",
  asset_halted: "Robinhood currently reports a trading halt for this Stock Token.",
  asset_not_canonical: "This Stock Token deployment is not the canonical Robinhood Chain contract.",
  eligibility_unverified: "Your eligibility for Stock Token trading is not verified yet.",
  eligibility_denied: "Stock Token trading is not available for your account.",
  terms_required: "Accept the Stock Token terms before trading.",
  sell_only: "Only selling is available for this account.",
  wallet_not_connected: "Connect the linked execution wallet before trading.",
  wallet_mismatch: "The connected wallet does not match the wallet bound to this account.",
  wrong_chain: "Robinhood Chain is required for Stock Token trading.",
  invalid_amount: "Enter a valid amount greater than zero.",
  insufficient_balance: "Your wallet balance is not enough for this amount.",
  insufficient_gas: "Your ETH balance is too low to pay network fees on Robinhood Chain.",
  quote_expired: "This quote expired. Request a fresh quote.",
  provider_rate_limited: "This execution provider is temporarily busy. Try refreshing the quote.",
  provider_authentication_failed: "An execution provider could not be authenticated.",
  provider_unavailable: "An execution provider is temporarily unavailable.",
  provider_invalid_response: "An execution provider returned an invalid response.",
  provider_unsupported_flow: "This execution provider flow is not supported.",
  no_liquidity: "No executable liquidity found.",
  no_executable_route: "No executable route is available for this amount right now.",
  approval_required: "An allowance approval is required before this trade can execute.",
  allowance_reset_required: "An allowance reset is required before this trade can execute.",
  simulation_failed: "The trade could not be simulated successfully.",
  user_rejected: "The wallet request was rejected.",
  transaction_reverted: "The transaction reverted on Robinhood Chain.",
  reconciliation_unknown: "The trade result is still being reconciled.",
  terminal_disabled: "Trading is not enabled for this account.",
  quote_requires_approval: "Complete the approval and request a fresh quote.",
  internal_error: "The trade could not be completed. Try again.",
};

export class TerminalTradeError extends Error {
  constructor(
    readonly code: TerminalTradeErrorCode,
    message?: string,
    readonly httpStatus = 409,
  ) {
    super(message ?? CUSTOMER_MESSAGES[code]);
    this.name = "TerminalTradeError";
  }
}

export interface CanonicalStockToken {
  uid: string;
  symbol: string;
  name: string;
  tokenAddress: Address;
  currentMultiplier: string | null;
  pendingMultiplier: string | null;
  pendingMultiplierEffectiveAt: string | null;
  status: string;
  isin?: string;
  logo?: string;
  tradingCapabilities: Array<{ capability: string; value?: string | boolean }>;
}

export interface StockTokenReferenceSnapshot {
  underlying: {
    bidUsd: string | null;
    askUsd: string | null;
    midUsd: string | null;
    generatedAt: string | null;
    isTradingHalt: boolean | null;
    dailyTradingVolume: string | null;
  };
  tokenReference: {
    /** BUY reference = underlying ask × currentMultiplier (§24). */
    buyReferenceUsd: string | null;
    /** SELL reference = underlying bid × currentMultiplier (§24). */
    sellReferenceUsd: string | null;
    midUsd: string | null;
    multiplier: string;
  };
  observedAt: string;
}

export interface StockTokenTradeQuote {
  asset: CanonicalStockToken;
  side: StockTokenTradeSide;
  sourceToken: Address;
  destinationToken: Address;
  inputAmount: bigint;
  inputAmountHuman: string;
  sourceDecimals: number;
  reference: StockTokenReferenceSnapshot;
  routerResult: SwapRouterResult;
  /** Selected action material; null when no executable route was selected. */
  selectedAction:
    | {
        type: "approval";
        nextAction: "reset_allowance_then_requote" | "approve_then_requote";
        proposal: { proposalId: string; kind: string; actionClass: string; expiresAt: string | null };
      }
    | {
        type: "swap";
        nextAction: "execute_swap";
        proposal: { proposalId: string; kind: string; actionClass: string; expiresAt: string | null };
      }
    | null;
}

// ---------------------------------------------------------------------------
// Asset resolution (§3, §22, §117)
// ---------------------------------------------------------------------------

export interface StockTokenAssetLookup {
  uid?: string;
  symbol?: string;
  address?: string;
}

/**
 * Resolve a canonical Stock Token for Robinhood Chain. UID is authoritative;
 * symbol is accepted for convenience but must resolve through the registry;
 * address must be the verified canonical deployment. Ticker/name alone never
 * establishes an executable token — the returned canonical contract is the
 * onchain-verified deployment for chain 4663.
 */
export async function resolveStockTokenTradeAsset(
  network: ChainNetwork,
  lookup: StockTokenAssetLookup,
): Promise<CanonicalStockToken> {
  if (network.id !== 4663) {
    throw new TerminalTradeError("wrong_chain", "Robinhood Chain mainnet (4663) is the only supported V1 chain");
  }
  let token: Awaited<ReturnType<typeof getStockTokenByUid>> = null;
  if (lookup.uid) token = await getStockTokenByUid(network, lookup.uid).catch(() => null);
  else if (lookup.address) token = await getStockTokenByAddress(network, getAddress(lookup.address)).catch(() => null);
  else if (lookup.symbol) token = await getStockToken(network, lookup.symbol.toUpperCase()).catch(() => null);
  if (!token) throw new TerminalTradeError("asset_not_found");
  const tokenAddress = token.canonicalForChain?.(network.id);
  if (!tokenAddress) throw new TerminalTradeError("asset_not_canonical");
  return {
    uid: token.uid,
    symbol: token.symbol,
    name: token.name,
    tokenAddress,
    currentMultiplier: token.currentMultiplier?.toFixed() ?? null,
    pendingMultiplier: token.pendingMultiplier?.toFixed() ?? null,
    pendingMultiplierEffectiveAt: token.pendingMultiplierEffectiveAt ?? null,
    status: token.status,
    ...(token.isin ? { isin: token.isin } : {}),
    ...(token.logo ? { logo: token.logo } : {}),
    tradingCapabilities: token.tradingCapabilities,
  };
}

// ---------------------------------------------------------------------------
// Terminal capability (§8, §124)
// ---------------------------------------------------------------------------

/**
 * Resolve the side-specific Terminal capability for a user. Wallet
 * connectivity, balances, RHJ tradingCapabilities, brokerage connectivity and
 * provider availability never establish eligibility; the persisted
 * eligibility attestation (chain_eligibility) plus the operator flags do.
 */
export async function resolveStockTokenTradeCapability(userId: string): Promise<StockTokenTerminalCapability> {
  // There are no feature gates: the Terminal is always available for viewing
  // and quoting. BUY execution acquires a Stock Token → the authoritative
  // stock_token_acquisition eligibility gate applies (§5); SELL disposes back
  // to USDG and is permitted by the pipeline (no sell gate exists in V1,
  // keeping the model extensible for a future sell-only policy, §124).
  const acquisition = await evaluateEligibility(userId, "stock_token_acquisition").catch(() => "unverified" as const);

  let executeBuy = false;
  let status: StockTokenTerminalCapability["status"];
  let reasonCode: string | undefined;

  if (acquisition === "restricted") {
    status = "restricted";
    reasonCode = "acquisition_restricted";
  } else if (acquisition === "unverified") {
    status = "unverified";
    reasonCode = "acquisition_unverified";
  } else {
    executeBuy = true;
    status = "enabled";
  }

  return {
    view: true,
    quoteBuy: true,
    executeBuy,
    quoteSell: true,
    executeSell: true,
    status,
    ...(reasonCode ? { reasonCode } : {}),
  };
}

/** Gate a Terminal side against the capability model (§29 step 8, §57-§58). */
export function requireTerminalSideCapability(
  capability: StockTokenTerminalCapability,
  side: StockTokenTradeSide,
  action: "quote" | "execute",
): void {
  const permitted =
    side === "buy"
      ? action === "quote"
        ? capability.quoteBuy
        : capability.executeBuy
      : action === "quote"
        ? capability.quoteSell
        : capability.executeSell;
  if (!permitted) {
    if (capability.status === "restricted") throw new TerminalTradeError("eligibility_denied");
    if (capability.status === "sell_only" && side === "buy") throw new TerminalTradeError("sell_only");
    if (capability.status === "unverified" && side === "buy" && action === "execute") {
      throw new TerminalTradeError("eligibility_unverified");
    }
    if (capability.status === "terms_required") throw new TerminalTradeError("terms_required");
    throw new TerminalTradeError("eligibility_denied");
  }
}

// ---------------------------------------------------------------------------
// Balances (§51)
// ---------------------------------------------------------------------------

const displayBalanceSchema = z.object({
  balanceWei: z.string().nullable(), symbol: z.string(), decimals: z.number().int().nonnegative().nullable(),
  status: z.enum(["available", "unavailable"]), observedAt: z.iso.datetime().nullable(),
});
export const stockTokenTradeBalancesSchema = z.object({
  eth: displayBalanceSchema,
  usdG: displayBalanceSchema,
  stockToken: displayBalanceSchema.extend({ rawBalance: z.string().nullable(), shareEquivalent: z.string().nullable() }),
});
export type StockTokenTradeBalances = z.infer<typeof stockTokenTradeBalancesSchema>;

/** Fresh display reads preserve failures as unavailable holdings. Execution reads independently. */
export async function getStockTokenTradeBalances(network: ChainNetwork, walletAddress: Address, stockTokenAddress: Address, multiplier: string | null): Promise<StockTokenTradeBalances> {
  const account = getAddress(walletAddress);
  const unavailable = (symbol: string) => ({ balanceWei: null, symbol, decimals: null, status: "unavailable" as const, observedAt: null });
  const readToken = async (address: Address, symbol: string): Promise<z.infer<typeof displayBalanceSchema>> => {
    try {
      const [balance, metadata] = await Promise.all([readErc20Balance(network, address, account), readTokenMetadata(network, address, "erc20")]);
      if (metadata.decimals === undefined) return unavailable(symbol);
      return { balanceWei: balance.toString(), symbol: metadata.symbol ?? symbol, decimals: metadata.decimals, status: "available", observedAt: new Date().toISOString() };
    } catch { return unavailable(symbol); }
  };
  const [eth, usdG, stock] = await Promise.all([
    getChainClients(network).public.getBalance({ address: account }).then(balance => ({ balanceWei: balance.toString(), symbol: "ETH", decimals: 18, status: "available" as const, observedAt: new Date().toISOString() }), () => unavailable("ETH")),
    readToken(ROBINHOOD_CHAIN_USDG, "USDG"), readToken(stockTokenAddress, "STOCK"),
  ]);
  let shareEquivalent: string | null = null;
  if (stock.balanceWei !== null && stock.decimals !== null && multiplier !== null) {
    try { const m = decimal(multiplier); if (m.isFinite() && m.isPositive()) shareEquivalent = decimal(stock.balanceWei).mul(m).div(decimal("10").pow(stock.decimals)).toFixed(); } catch { /* Unknown conversion stays unavailable. */ }
  }
  return stockTokenTradeBalancesSchema.parse({ eth, usdG, stockToken: { ...stock, rawBalance: stock.balanceWei, shareEquivalent } });
}

// ---------------------------------------------------------------------------
// Reference snapshot (§24-§25)
// ---------------------------------------------------------------------------

function buildReferenceSnapshot(
  underlying: Awaited<ReturnType<typeof getRhjUnderlyingQuote>>,
  multiplier: string | null,
): StockTokenReferenceSnapshot {
  const bid = underlying.bid ?? null;
  const ask = underlying.ask ?? null;
  const parsedBid = bid !== null ? decimal(bid) : null;
  const parsedAsk = ask !== null ? decimal(ask) : null;
  let mid: ReturnType<typeof decimal> | null = null;
  if (parsedBid !== null && parsedAsk !== null) {
    try {
      const candidate = parsedBid.plus(parsedAsk).div(2);
      if (candidate.isFinite()) mid = candidate;
    } catch {
      mid = null;
    }
  }
  let parsedMultiplier: ReturnType<typeof decimal> | null = null;
  if (multiplier) {
    try {
      const candidate = decimal(multiplier);
      if (candidate.isFinite() && candidate.isPositive()) parsedMultiplier = candidate;
    } catch {
      parsedMultiplier = null;
    }
  }
  const mul = (value: ReturnType<typeof decimal> | null): string | null =>
    value !== null && parsedMultiplier !== null ? value.mul(parsedMultiplier).toFixed() : null;
  return {
    underlying: {
      bidUsd: parsedBid?.toFixed() ?? null,
      askUsd: parsedAsk?.toFixed() ?? null,
      midUsd: mid?.toFixed() ?? null,
      generatedAt: underlying.generatedAt ?? null,
      isTradingHalt: underlying.isTradingHalt ?? null,
      dailyTradingVolume: underlying.dailyTradingVolume ?? null,
    },
    tokenReference: {
      buyReferenceUsd: mul(parsedAsk),
      sellReferenceUsd: mul(parsedBid),
      midUsd: mul(mid),
      multiplier: parsedMultiplier?.toFixed() ?? multiplier ?? "1",
    },
    observedAt: underlying.observedAt,
  };
}

// ---------------------------------------------------------------------------
// Proposal construction (§30, §46)
// ---------------------------------------------------------------------------

function approvalProposalKind(provider: string, allowanceReset: boolean): string {
  return allowanceReset ? `reset_${provider}` : `approve_${provider}`;
}

async function persistApprovalProposal(
  userId: string,
  network: ChainNetwork,
  side: StockTokenTradeSide,
  asset: CanonicalStockToken,
  sourceToken: Address,
  destinationToken: Address,
  inputAmountHuman: string,
  inputAmountBaseUnits: string,
  provider: string,
  quoteId: string | undefined,
  expiresAt: Date | undefined,
  approval: SwapApprovalRequirement,
  approvalPlan: ExecutionPlan,
  allowanceReset: boolean,
  taker: Address,
  slippageBps?: number,
): Promise<{ proposalId: string; kind: string; actionClass: string; expiresAt: string | null }> {
  validateApprovalPlan(approval, approvalPlan);
  const persisted = await createChainProposal(userId, {
    chainId: network.id,
    actionClass: "token_approval",
    kind: approvalProposalKind(provider, allowanceReset),
    provider,
    ...(quoteId ? { quoteId } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    payload: {
      side,
      assetUid: asset.uid,
      stockToken: asset.tokenAddress,
      usdG: ROBINHOOD_CHAIN_USDG,
      sellToken: sourceToken,
      buyToken: destinationToken,
      sellAmount: inputAmountBaseUnits,
      sellAmountHuman: inputAmountHuman,
      prerequisite: "erc20_allowance",
      approvalToken: approval.token,
      spender: approval.spender,
      approvalAmount: approval.amount.toString(),
      requiredApprovalAmount: approval.amount.toString(),
      currentAllowance: approval.currentAllowance?.toString() ?? null,
      ...(allowanceReset ? { allowanceReset: true } : {}),
    },
    plan: approvalPlan,
    executionWallet: getAddress(taker),
    ...(slippageBps !== undefined ? { slippageBps } : {}),
  });
  return {
    proposalId: persisted.proposalId,
    kind: approvalProposalKind(provider, allowanceReset),
    actionClass: "token_approval",
    expiresAt: persisted.expiresAt?.toISOString() ?? null,
  };
}

async function persistSwapProposal(
  userId: string,
  network: ChainNetwork,
  side: StockTokenTradeSide,
  asset: CanonicalStockToken,
  sourceToken: Address,
  destinationToken: Address,
  inputAmountHuman: string,
  inputAmountBaseUnits: string,
  quote: SwapQuote,
  taker: Address,
  slippageBps?: number,
): Promise<{ proposalId: string; kind: string; actionClass: string; expiresAt: string | null }> {
  if (!quote.executionPlan) {
    throw new TerminalTradeError(
      "no_executable_route",
      "Selected quote has no executable final plan; request a fresh quote.",
    );
  }
  const persisted = await createChainProposal(userId, {
    chainId: network.id,
    actionClass: "swap",
    kind: `swap_${quote.provider}`,
    provider: quote.provider,
    ...(quote.quoteId ? { quoteId: quote.quoteId } : {}),
    ...(quote.expiresAt ? { expiresAt: quote.expiresAt } : {}),
    payload: {
      side,
      assetUid: asset.uid,
      stockToken: asset.tokenAddress,
      usdG: ROBINHOOD_CHAIN_USDG,
      sellToken: quote.sellToken,
      buyToken: quote.buyToken,
      sellAmount: quote.sellAmount.toString(),
      buyAmount: quote.buyAmount.toString(),
      minimumBuyAmount: quote.minimumBuyAmount?.toString() ?? null,
      protocolPath: quote.protocolPath,
      routeKind: quote.routeKind ?? null,
      sellAmountHuman: inputAmountHuman,
    },
    plan: quote.executionPlan,
    executionWallet: getAddress(taker),
    ...(slippageBps !== undefined ? { slippageBps } : {}),
  });
  return {
    proposalId: persisted.proposalId,
    kind: `swap_${quote.provider}`,
    actionClass: "swap",
    expiresAt: persisted.expiresAt?.toISOString() ?? null,
  };
}

/**
 * Persist the approval/allowance-reset action proposal for the selected
 * provider quote. Returns the opaque proposal reference the execution system
 * consumes.
 */
export async function buildApprovalActionProposal(
  userId: string,
  network: ChainNetwork,
  trade: {
    side: StockTokenTradeSide;
    asset: CanonicalStockToken;
    sourceToken: Address;
    destinationToken: Address;
    inputAmountHuman: string;
    inputAmount: bigint;
  },
  selected: SwapQuote,
  taker: Address,
  slippageBps?: number,
): Promise<{ proposalId: string; kind: string; actionClass: string; expiresAt: string | null }> {
  const approval = selected.approval;
  if (!approval) throw new TerminalTradeError("approval_required");
  const allowanceReset = Boolean(approval.cancelExecutionPlan);
  // Provider-supplied approval calldata is used when present; otherwise the
  // exact provider-derived allowance is converted to a plain ERC-20 approve
  // for the provider-returned spender (§46). Unlimited amounts are never
  // substituted.
  const plan =
    approval.cancelExecutionPlan ??
    approval.executionPlan ??
    erc20ApprovePlan(network, taker, approval.token, approval.spender, approval.amount);
  return persistApprovalProposal(
    userId,
    network,
    trade.side,
    trade.asset,
    trade.sourceToken,
    trade.destinationToken,
    trade.inputAmountHuman,
    trade.inputAmount.toString(),
    selected.provider,
    selected.quoteId,
    selected.expiresAt,
    approval,
    plan,
    allowanceReset,
    taker,
    slippageBps,
  );
}

/** Persist the final swap action proposal for the selected provider quote. */
export async function buildSwapActionProposal(
  userId: string,
  network: ChainNetwork,
  trade: {
    side: StockTokenTradeSide;
    asset: CanonicalStockToken;
    sourceToken: Address;
    destinationToken: Address;
    inputAmountHuman: string;
    inputAmount: bigint;
  },
  selected: SwapQuote,
  taker: Address,
  slippageBps?: number,
): Promise<{ proposalId: string; kind: string; actionClass: string; expiresAt: string | null }> {
  return persistSwapProposal(
    userId,
    network,
    trade.side,
    trade.asset,
    trade.sourceToken,
    trade.destinationToken,
    trade.inputAmountHuman,
    trade.inputAmount.toString(),
    selected,
    taker,
    slippageBps,
  );
}

// ---------------------------------------------------------------------------
// Quote orchestration (§29, §3)
// ---------------------------------------------------------------------------

export interface QuoteStockTokenTradeInput {
  userId: string;
  network: ChainNetwork;
  assetLookup: StockTokenAssetLookup;
  side: StockTokenTradeSide;
  /** Human decimal source amount. */
  inputAmount: string;
  slippageBps?: number;
  /** Bound execution wallet — never an arbitrary browser taker. */
  walletAddress: Address;
  /** Optional pre-resolved capability (avoids a second DB read). */
  capability?: StockTokenTerminalCapability;
  /** Optional signed-intent override (agent path); defaults to the env flag. */
  gasless?: boolean;
}

/**
 * Quote a canonical Stock Token trade (§29 steps 1-15). The canonical pair
 * policy, active/halt policy, decimal conversion, provider quoting and
 * approval-prerequisite generation all live here — exactly the behavior the
 * agent tool and the Terminal share.
 */
export async function quoteStockTokenTrade(input: QuoteStockTokenTradeInput): Promise<StockTokenTradeQuote> {
  const asset = await resolveStockTokenTradeAsset(input.network, input.assetLookup);
  if (asset.status !== "active") {
    throw new TerminalTradeError(
      "asset_inactive",
      `Robinhood reports ${asset.symbol} Stock Token status=${asset.status}`,
    );
  }
  // Terminal capability gating is enforced by the caller (the Terminal BFF
  // passes a resolved capability; the agent path deliberately skips the
  // Terminal enablement flags — the authoritative eligibility gate lives in
  // prepareChainAction §5).
  if (input.capability) {
    requireTerminalSideCapability(input.capability, input.side, "quote");
  }

  // RHJ safety snapshot (§29 step 7): fresh halt + reference data.
  const underlying = await getRhjUnderlyingQuote(asset.symbol, {
    mode: "strict",
    deployment: { chainId: input.network.id, tokenAddress: asset.tokenAddress },
  }).catch(() => null);
  if (!underlying || !isRhjQuoteFresh(underlying.generatedAt, underlying.observedAt, getEnv().STOCK_TOKEN_TERMINAL_MAX_RHJ_SAFETY_AGE_SECONDS * 1000)) {
    throw new TerminalTradeError(
      "provider_unavailable",
      "Robinhood's underlying quote is unavailable; the trade fails closed without fresh status.",
    );
  }
  if (underlying.isTradingHalt !== false) throw new TerminalTradeError("asset_halted");

  const sourceToken: Address = input.side === "buy" ? ROBINHOOD_CHAIN_USDG : asset.tokenAddress;
  const destinationToken: Address = input.side === "buy" ? asset.tokenAddress : ROBINHOOD_CHAIN_USDG;
  const sourceMetadata = await readTokenMetadata(input.network, sourceToken, "erc20");
  if (sourceMetadata.decimals === undefined) {
    throw new TerminalTradeError("provider_invalid_response", `Unable to read ERC-20 decimals for ${sourceToken}.`);
  }
  const sourceDecimals = sourceMetadata.decimals;
  let inputBaseUnits: bigint;
  try {
    inputBaseUnits = parseUnits(input.inputAmount, sourceDecimals);
  } catch {
    throw new TerminalTradeError("invalid_amount");
  }
  if (inputBaseUnits <= 0n) throw new TerminalTradeError("invalid_amount");

  // Balance validation (§29 step 12) — the user can only quote what they hold.
  const taker = getAddress(input.walletAddress);
  const balance = input.side === "buy" ? ROBINHOOD_CHAIN_USDG : asset.tokenAddress;
  const held = await readErc20Balance(input.network, balance, taker).catch(() => null);
  if (held === null) {
    throw new TerminalTradeError("provider_unavailable", "The wallet balance could not be verified.");
  }
  if (held < inputBaseUnits) throw new TerminalTradeError("insufficient_balance");

  const { resolveUniswapDeploymentsFromRegistry } = await import("@robinhood-agent/robinhood-chain");
  const deployment = resolveUniswapDeploymentsFromRegistry(input.network.id);

  // Only Uniswap is supported: the Uniswap Trading API, direct v2/v3/v4 AMM
  // routes and the UniswapX signed-intent route are queried and ranked
  // together whenever executable (§11-§13, §47).
  const result = await quoteSwaps(
    input.network,
    {
      chainId: input.network.id,
      sellToken: sourceToken,
      buyToken: destinationToken,
      sellAmount: inputBaseUnits,
      taker,
      ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
      provider: "best",
      ...(input.gasless === true ? { gasless: true } : {}),
    },
    {
      ammDeployment: deployment,
      includeIntentRoutes: true,
    },
  );

  const reference = buildReferenceSnapshot(underlying, asset.currentMultiplier);

  // Selected action material — approval prerequisite or the executable swap.
  const selected = result.selected;
  let selectedAction: StockTokenTradeQuote["selectedAction"] = null;
  if (selected) {
    if (selected.approval) {
      const allowanceReset = Boolean(selected.approval.cancelExecutionPlan);
      const approvalPlan =
        selected.approval.cancelExecutionPlan ??
        selected.approval.executionPlan ??
        erc20ApprovePlan(
          input.network,
          taker,
          selected.approval.token,
          selected.approval.spender,
          selected.approval.amount,
        );
      const proposal = await persistApprovalProposal(
        input.userId,
        input.network,
        input.side,
        asset,
        sourceToken,
        destinationToken,
        input.inputAmount,
        inputBaseUnits.toString(),
        selected.provider,
        selected.quoteId,
        selected.expiresAt,
        selected.approval,
        approvalPlan,
        allowanceReset,
        taker,
        input.slippageBps,
      );
      selectedAction = {
        type: "approval",
        nextAction: allowanceReset ? "reset_allowance_then_requote" : "approve_then_requote",
        proposal,
      };
    } else {
      const proposal = await persistSwapProposal(
        input.userId,
        input.network,
        input.side,
        asset,
        sourceToken,
        destinationToken,
        input.inputAmount,
        inputBaseUnits.toString(),
        selected,
        taker,
        input.slippageBps,
      );
      selectedAction = { type: "swap", nextAction: "execute_swap", proposal };
    }
  }

  return {
    asset,
    side: input.side,
    sourceToken,
    destinationToken,
    inputAmount: inputBaseUnits,
    inputAmountHuman: input.inputAmount,
    sourceDecimals,
    reference,
    routerResult: result,
    selectedAction,
  };
}

// ---------------------------------------------------------------------------
// Presentation helpers shared by agent + Terminal
// ---------------------------------------------------------------------------

export interface StockTokenTradeProviderFailureView {
  provider: string;
  code: string;
  customerMessage: string;
}

const PROVIDER_FAILURE_CUSTOMER: Record<string, string> = {
  rate_limited: "This execution provider is temporarily busy. Try refreshing the quote.",
  provider_unauthorized: "An execution provider could not be authenticated.",
  provider_circuit_open: "This execution provider is temporarily unhealthy and was not queried.",
  provider_unavailable: "An execution provider is temporarily unavailable.",
  provider_api_error: "An execution provider returned an invalid response.",
  unsupported_provider_flow: "This execution provider flow is not supported.",
  unsupported_pair: "This execution provider does not support the requested pair.",
  invalid_request: "The execution provider rejected the request.",
  no_liquidity: "No executable liquidity found.",
};

export function providerFailureViews(
  failures: SwapProviderFailure[] | undefined,
): StockTokenTradeProviderFailureView[] {
  return (failures ?? []).map((failure) => ({
    provider: failure.provider,
    code: failure.code,
    customerMessage:
      PROVIDER_FAILURE_CUSTOMER[failure.code] ?? "This execution provider could not complete the request.",
  }));
}

/** Format a base-unit amount as a human decimal string (display only). */
export function formatBaseUnits(value: bigint, decimals: number): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = value / divisor;
  const fraction = value % divisor;
  if (fraction === 0n) return whole.toString();
  const frac = fraction.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole}.${frac}`;
}

/**
 * §46 rule 6: provider-supplied approval calldata is executable only after
 * validating it is actually `ERC20.approve` against the expected source token.
 * The plan must target the exact approval token; when it carries data, the
 * selector must be `approve(address,uint256)` (0x095ea7b3). A provider quote
 * that reports an allowance requirement for a different contract is rejected —
 * the application never blindly signs provider calldata.
 */
const APPROVE_SELECTOR = "0x095ea7b3";

function validateApprovalPlan(approval: SwapApprovalRequirement, plan: ExecutionPlan): void {
  if (plan.type !== "transaction") return;
  const expectedToken = getAddress(approval.token);
  if (getAddress(plan.to) !== expectedToken) {
    throw new TerminalTradeError(
      "provider_invalid_response",
      "The provider approval targets a different token than the quoted source; the quote was rejected.",
    );
  }
  if (plan.data && plan.data !== "0x" && plan.data.slice(0, 10).toLowerCase() !== APPROVE_SELECTOR) {
    throw new TerminalTradeError(
      "provider_invalid_response",
      "The provider approval calldata is not an ERC-20 approve; the quote was rejected.",
    );
  }
}

export { ROBINHOOD_CHAIN_USDG };
