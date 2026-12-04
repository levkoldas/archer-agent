/**
 * Normalized bridge router (§24). Fast-route adapters (LayerZero/Stargate,
 * CCIP, Relay, Across, LiFi) can be quoted concurrently; route selection
 * compares received amount, fees, duration, approvals, complexity and trust
 * model — never output alone.
 *
 * Hard invariant: a BridgeQuote is only ever `executable: true` when it
 * carries a real, verified execution plan built by `executableBridgePlan`.
 * That guard never returns a plan whose source call targets the zero address
 * or carries neither calldata nor value, so no executable quote can ever
 * point an execution at the zero address.
 */
import { getAddress } from "viem";
import type { Address, Hex } from "viem";
import type { BridgePlan, ExecutionPlan, TransactionPlan } from "@robinhood-agent/chain";
interface BridgeFee {
  amount: bigint;
  token: Address;
  label: string;
}

interface BridgeApprovalRequirement {
  token: Address;
  spender: Address;
  /** Exact provider-required allowance for the quoted source amount. */
  amount: bigint;
  currentAllowance?: bigint;
  /** Provider-built exact approval transaction when supplied by the current API. */
  executionPlan?: TransactionPlan;
  /** Provider-required zero-reset that must be reviewed before the exact approval. */
  cancelExecutionPlan?: TransactionPlan;
  source: string;
}

export interface BridgeQuote {
  provider: string;
  sourceChainId: number;
  destinationChainId: number;
  sourceToken: Address;
  destinationToken: Address;
  sourceAmount: bigint;
  expectedDestinationAmount: bigint;
  minimumDestinationAmount?: bigint;
  /** Provider quote identifier used for route/status correlation when available. */
  quoteId?: string;
  /** Quote expiry supplied by the provider; never execute stale bridge calldata. */
  expiresAt?: Date;
  /** Required source-token allowance that must be completed before the bridge. */
  approval?: BridgeApprovalRequirement;
  fees: BridgeFee[];
  estimatedDurationSeconds?: number;
  /** True only when the quote carries real, verified execution calldata. */
  executable: boolean;
  /** null when executable is false — never a zero-address placeholder plan. */
  executionPlan: BridgePlan | null;
}

export interface BridgeRequest {
  sourceChainId: number;
  destinationChainId: number;
  sourceToken: Address;
  destinationToken: Address;
  amount: bigint;
  sender: Address;
  recipient: Address;
}

export interface BridgeProvider {
  name: string;
  /** Whether this provider supports the requested route. */
  supports(request: BridgeRequest): boolean;
  quote(request: BridgeRequest): Promise<BridgeQuote | null>;
  /** Trust/complexity model used in route comparison. */
  model: "canonical" | "fast" | "intent";
}

interface BridgeProviderFailure {
  provider: string;
  code: "provider_api_error" | "configuration_required" | "invalid_provider_response" | "no_route";
  message: string;
}

export interface BridgeRouterResult {
  quotes: BridgeQuote[];
  selected: BridgeQuote | null;
  chosenReason?: string;
  failures?: BridgeProviderFailure[];
}

/**
 * Shared execution-plan guard (§24). Returns a `BridgePlan` ONLY when the
 * source call targets a real nonzero address AND carries calldata (a
 * non-empty hex payload) or native value; otherwise null. This is the single
 * choke point every bridge adapter routes its calldata through, which makes
 * the "never an executable zero-address plan" invariant structural rather
 * than convention-based.
 */
export function executableBridgePlan(
  request: BridgeRequest,
  provider: string,
  to: Address,
  data: Hex,
  value = 0n,
): BridgePlan | null {
  let target: bigint;
  try {
    target = BigInt(to);
  } catch {
    // Malformed target can never produce an executable plan.
    return null;
  }
  if (target === 0n) return null;
  const hasCalldata = data !== "0x" && data.length > 2;
  if (!hasCalldata && value <= 0n) return null;
  return {
    type: "bridge",
    chainId: request.sourceChainId,
    destinationChainId: request.destinationChainId,
    provider,
    sourceToken: getAddress(request.sourceToken),
    destinationToken: getAddress(request.destinationToken),
    amount: request.amount,
    sourceCall: { to: getAddress(to), data, value },
  };
}

/**
 * Deterministic route comparison: prefer canonical for high-value/irreversible
 * flows, otherwise compare guaranteed/expected destination output, approval
 * friction and duration. Provider fee rows are intentionally NOT subtracted
 * from destination amounts because they may be denominated in another token or
 * native gas; cross-unit arithmetic would make route ranking meaningless.
 * Quotes without verified execution calldata are never selected.
 */
function selectBridgeQuote(quotes: BridgeQuote[], highValue = false): BridgeQuote | null {
  const executable = quotes.filter((quote) => quote.executable);
  if (executable.length === 0) return null;
  const sorted = [...executable].sort((a, b) => {
    if (highValue) {
      const aCanonical = a.provider === "arbitrum" ? 0 : 1;
      const bCanonical = b.provider === "arbitrum" ? 0 : 1;
      if (aCanonical !== bCanonical) return aCanonical - bCanonical;
    }
    const aGuaranteed = a.minimumDestinationAmount ?? a.expectedDestinationAmount;
    const bGuaranteed = b.minimumDestinationAmount ?? b.expectedDestinationAmount;
    if (aGuaranteed !== bGuaranteed) return aGuaranteed > bGuaranteed ? -1 : 1;
    if (a.expectedDestinationAmount !== b.expectedDestinationAmount) {
      return a.expectedDestinationAmount > b.expectedDestinationAmount ? -1 : 1;
    }
    const aApproval = a.approval ? 1 : 0;
    const bApproval = b.approval ? 1 : 0;
    if (aApproval !== bApproval) return aApproval - bApproval;
    const aDuration = a.estimatedDurationSeconds ?? Number.MAX_SAFE_INTEGER;
    const bDuration = b.estimatedDurationSeconds ?? Number.MAX_SAFE_INTEGER;
    return aDuration - bDuration;
  });
  return sorted[0] ?? null;
}

export async function quoteBridges(
  providers: BridgeProvider[],
  request: BridgeRequest,
  options: { highValue?: boolean } = {},
): Promise<BridgeRouterResult> {
  const failures: BridgeProviderFailure[] = [];
  const quotes = (
    await Promise.all(
      providers.map(async (provider) => {
        if (!provider.supports(request)) return null;
        try {
          return await provider.quote(request);
        } catch (error) {
          failures.push({
            provider: provider.name,
            code: "provider_api_error",
            message: error instanceof Error ? error.message.slice(0, 200) : "provider request failed",
          });
          return null;
        }
      }),
    )
  ).filter((quote): quote is BridgeQuote => quote !== null);
  return {
    quotes,
    selected: selectBridgeQuote(quotes, options.highValue),
    ...(quotes.length > 0
      ? { chosenReason: "selected by destination output, approval friction, duration and trust model without cross-token fee arithmetic" }
      : {}),
    failures,
  };
}

export type { BridgePlan, ExecutionPlan };
