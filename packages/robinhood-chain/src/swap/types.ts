/**
 * Shared Robinhood Chain swap normalization. Provider responses are converted
 * into one deterministic shape before any action can be proposed. Approval
 * requirements are first-class prerequisites: they must survive quote
 * normalization so the application can prepare the provider-authorized
 * allowance before re-quoting the final swap.
 *
 * The terminal supports exactly one swap provider family: Uniswap (Trading
 * API, UniswapX intent route, and direct v2/v3/v4 AMM quotes). No other
 * execution provider is configured or queried.
 */
import type { Address } from "viem";
import type { ExecutionPlan } from "@robinhood-agent/chain";

export type SwapProviderName = "uniswap" | "uniswapx";

type SwapFailureCode =
  | "no_liquidity"
  | "unsupported_pair"
  | "unsupported_provider_flow"
  | "invalid_request"
  | "provider_unauthorized"
  | "rate_limited"
  | "provider_unavailable"
  | "provider_api_error"
  | "provider_circuit_open";

export interface SwapProviderFailure {
  provider: string;
  code: SwapFailureCode;
  message: string;
  httpStatus?: number;
}

/** A sanitized provider error that the router can classify without string guessing. */
export class SwapProviderError extends Error {
  constructor(
    public readonly provider: string,
    public readonly code: SwapFailureCode,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "SwapProviderError";
  }
}

/**
 * ERC-20 allowance prerequisite returned by a routing provider. `spender`
 * must come from the provider's current response (Uniswap check_approval),
 * never a hard-coded router guess. The final swap must be re-quoted after
 * this prerequisite is confirmed because calldata, allowance state and expiry
 * may have changed.
 */
export interface SwapApprovalRequirement {
  token: Address;
  spender: Address;
  amount: bigint;
  currentAllowance?: bigint;
  source: SwapProviderName;
  /** Provider-produced approval transaction when the API supplies one. */
  executionPlan?: ExecutionPlan;
  /** Some tokens require allowance reset-to-zero before a new approval. */
  cancelExecutionPlan?: ExecutionPlan;
}

export interface SwapQuote {
  provider: string;
  chainId: number;
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
  buyAmount: bigint;
  minimumBuyAmount?: bigint;
  maximumSellAmount?: bigint;
  gasEstimate?: bigint;
  protocolPath: string[];
  routeKind?: "aggregated" | "amm" | "intent";
  expiresAt?: Date;
  /** Provider-side quote identifier for provenance/reconciliation. */
  quoteId?: string;
  /** Allowance action that must complete before this quote can be executed. */
  approval?: SwapApprovalRequirement | null;
  /** Final execution is intentionally absent when an approval prerequisite must be completed first. */
  executionPlan?: ExecutionPlan;
}

export interface SwapRequest {
  chainId: number;
  sellToken: Address;
  buyToken: Address;
  /** Exact input in base units. */
  sellAmount: bigint;
  /** Exact output in base units (for exact-output quotes). */
  buyAmount?: bigint;
  taker: Address;
  slippageBps?: number;
  /** Preferred provider or "best". */
  provider?: SwapProviderName | "best";
  /**
   * When true, use supported signed-intent routes (UniswapX). A quote may
   * still expose a standard ERC-20 approval prerequisite; after that approval
   * confirms the application must re-quote before asking for the intent
   * signature.
   */
  gasless?: boolean;
}

export interface SwapRouterResult {
  quotes: SwapQuote[];
  /** Chosen quote (highest exact-output amount; gas is only a tie-breaker). */
  selected: SwapQuote | null;
  chosenReason?: string;
  /** Structured failures so provider/API errors are never called "no liquidity". */
  failures?: SwapProviderFailure[];
}
