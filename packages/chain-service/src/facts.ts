/**
 * ActionFacts (§16). The single trusted structure consumed by eligibility,
 * policy, approval, confirmation UI and automation. ActionFacts are derived
 * server-side from the immutable proposal snapshot — never from model-supplied
 * fields. The LLM cannot annotate, forget or mutate any fact here.
 */
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { erc20Abi, type ExecutionPlan } from "@robinhood-agent/chain";
import type { ChainPolicyClass } from "./policy.js";
import type { ChainRestrictedCapability } from "./eligibility.js";
import type { ChainRiskClass } from "./risk.js";

interface ActionNativeFlow {
  to: string;
  valueWei: string;
}

interface ActionErc20Flow {
  token: string;
  amount: string;
  from?: string;
  to?: string;
}

interface ActionAllowanceChange {
  token: string;
  spender: string;
  /** Requested allowance in base units ("0" for a reset). */
  amount: string;
  /** true when the requested allowance is 2^256-1 (unlimited). */
  unlimited: boolean;
  /** Source of the spender/amount: provider quote or decoded calldata. */
  source: string;
}

export interface ActionFacts {
  chainId: number;
  actionClass: ChainPolicyClass;
  kind: string;
  protocol?: string;
  target?: string;
  executionAccount: string;
  nativeFlows: ActionNativeFlow[];
  erc20Flows: ActionErc20Flow[];
  recipients: string[];
  spenders: string[];
  allowanceChanges: ActionAllowanceChange[];
  inputToken?: string;
  inputMaximum?: string;
  outputToken?: string;
  outputMinimum?: string;
  slippageBps?: number;
  bridgeDestinationChainId?: number;
  estimatedGas?: { gasUnits: string; costWei: string };
  leverage?: number;
  riskClass: ChainRiskClass;
  restrictedCapabilities: ChainRestrictedCapability[];
  /** true when the target contract is not proven verified/registry-known. */
  unverifiedTarget: boolean;
  quote?: { provider: string; quoteId?: string; expiresAt?: string };
}

export const UNLIMITED_ALLOWANCE = (1n << 256n) - 1n;

const TRANSFER_SELECTOR = "0xa9059cbb";
const APPROVE_SELECTOR = "0x095ea7b3";

/** Decimal / hex string matchers, hoisted so they are not recompiled per facts derivation. */
const DECIMAL_RE = /^\d+$/;
const HEX_RE = /^0x[0-9a-fA-F]+$/;

interface DecodedErc20Call {
  kind: "transfer" | "approve" | "unknown";
  token: Address;
  to?: Address;
  spender?: Address;
  amount?: bigint;
}

/** Decode an ERC-20 transfer/approve call against a token address. */
function decodeErc20Call(token: Address, data: Hex): DecodedErc20Call {
  if (data === "0x" || data.length < 10) return { kind: "unknown", token };
  const selector = data.slice(0, 10);
  if (selector === TRANSFER_SELECTOR) {
    try {
      const decoded = decodeFunctionData({ abi: erc20Abi, data });
      if (decoded.functionName !== "transfer") return { kind: "unknown", token };
      const [to, amount] = decoded.args as [Address, bigint];
      return { kind: "transfer", token, to, amount };
    } catch {
      return { kind: "unknown", token };
    }
  }
  if (selector === APPROVE_SELECTOR) {
    try {
      const decoded = decodeFunctionData({ abi: erc20Abi, data });
      if (decoded.functionName !== "approve") return { kind: "unknown", token };
      const [spender, amount] = decoded.args as [Address, bigint];
      return { kind: "approve", token, spender, amount };
    } catch {
      return { kind: "unknown", token };
    }
  }
  return { kind: "unknown", token };
}

function normalizeAddress(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return getAddress(value);
  } catch {
    return value.toLowerCase();
  }
}

interface DeriveFactsInput {
  chainId: number;
  actionClass: ChainPolicyClass;
  kind: string;
  protocol?: string;
  target?: string;
  executionAccount: string;
  plan: ExecutionPlan | null;
  /** Provider quote payload (immutable snapshot payload). */
  payload: Record<string, unknown> | null;
  slippageBps?: number;
  recipient?: string;
  quote?: { provider: string; quoteId?: string; expiresAt?: string };
  /** Optional extra spend/allowance facts carried by the proposal. */
  additional?: {
    inputToken?: string;
    inputMaximum?: string;
    outputToken?: string;
    outputMinimum?: string;
    spender?: string;
    allowanceChange?: string;
    bridgeDestinationChainId?: number;
  };
  /** Assets the caller has already classified as restricted (perpetuals). */
  inherentRestricted?: ChainRestrictedCapability[];
}

/**
 * Derive trusted ActionFacts from the immutable proposal snapshot. Every flow
 * is derived from the plan/calldata or the provider payload — never from
 * model-supplied fields.
 */
export function deriveActionFacts(input: DeriveFactsInput): ActionFacts {
  const nativeFlows: ActionNativeFlow[] = [];
  const erc20Flows: ActionErc20Flow[] = [];
  const allowanceChanges: ActionAllowanceChange[] = [];
  const recipients = new Set<string>();
  const spenders = new Set<string>();
  const executionAccount = normalizeAddress(input.executionAccount) ?? input.executionAccount;
  const plan = input.plan;
  let inputToken: string | undefined;
  let inputMaximum: string | undefined;
  let outputToken: string | undefined;
  let outputMinimum: string | undefined;
  let spenderOverride: string | undefined;
  let allowanceOverride: string | undefined;
  let bridgeDestinationChainId: number | undefined;

  // 1. Economics derived from the execution plan (authoritative).
  if (plan) {
    switch (plan.type) {
      case "transaction": {
        const to = normalizeAddress(plan.to) ?? plan.to;
        if (plan.value > 0n) nativeFlows.push({ to, valueWei: plan.value.toString() });
        const decoded = decodeErc20Call(plan.to, plan.data);
        if (decoded.kind === "transfer" && decoded.to && decoded.amount !== undefined) {
          erc20Flows.push({ token: plan.to, amount: decoded.amount.toString(), from: executionAccount, to: decoded.to });
          recipients.add(decoded.to);
          outputToken = plan.to;
          outputMinimum = decoded.amount.toString();
        } else if (decoded.kind === "approve" && decoded.spender && decoded.amount !== undefined) {
          allowanceChanges.push({
            token: plan.to,
            spender: decoded.spender,
            amount: decoded.amount.toString(),
            unlimited: decoded.amount === UNLIMITED_ALLOWANCE,
            source: "decoded_calldata",
          });
          spenders.add(decoded.spender);
          inputToken = plan.to;
        } else {
          recipients.add(to);
        }
        break;
      }
      case "batch_transaction": {
        for (const call of plan.calls) {
          const target = normalizeAddress(call.to) ?? call.to;
          if (call.value > 0n) nativeFlows.push({ to: target, valueWei: call.value.toString() });
          const decoded = decodeErc20Call(call.to, call.data);
          if (decoded.kind === "transfer" && decoded.to && decoded.amount !== undefined) {
            erc20Flows.push({ token: call.to, amount: decoded.amount.toString(), from: executionAccount, to: decoded.to });
            recipients.add(decoded.to);
          } else if (decoded.kind === "approve" && decoded.spender && decoded.amount !== undefined) {
            allowanceChanges.push({
              token: call.to,
              spender: decoded.spender,
              amount: decoded.amount.toString(),
              unlimited: decoded.amount === UNLIMITED_ALLOWANCE,
              source: "decoded_calldata",
            });
            spenders.add(decoded.spender);
          } else {
            recipients.add(target);
          }
        }
        break;
      }
      case "bridge": {
        bridgeDestinationChainId = plan.destinationChainId;
        const sourceCallTo = normalizeAddress(plan.sourceCall.to) ?? plan.sourceCall.to;
        if (plan.sourceCall.value > 0n) nativeFlows.push({ to: sourceCallTo, valueWei: plan.sourceCall.value.toString() });
        erc20Flows.push({
          token: plan.sourceToken,
          amount: plan.amount.toString(),
          from: executionAccount,
          to: sourceCallTo,
        });
        recipients.add(sourceCallTo);
        outputToken = plan.destinationToken;
        inputToken = plan.sourceToken;
        inputMaximum = plan.amount.toString();
        break;
      }
      case "user_operation": {
        for (const call of plan.calls) {
          const target = normalizeAddress(call.to) ?? call.to;
          if (call.value > 0n) nativeFlows.push({ to: target, valueWei: call.value.toString() });
          const decoded = decodeErc20Call(call.to, call.data);
          if (decoded.kind === "transfer" && decoded.to && decoded.amount !== undefined) {
            erc20Flows.push({ token: call.to, amount: decoded.amount.toString(), from: executionAccount, to: decoded.to });
            recipients.add(decoded.to);
          } else if (decoded.kind === "approve" && decoded.spender && decoded.amount !== undefined) {
            allowanceChanges.push({
              token: call.to,
              spender: decoded.spender,
              amount: decoded.amount.toString(),
              unlimited: decoded.amount === UNLIMITED_ALLOWANCE,
              source: "decoded_calldata",
            });
            spenders.add(decoded.spender);
          }
        }
        break;
      }
      case "typed_data":
      case "provider_authorization": {
        // No EVM calldata; economics come from the provider payload below.
        break;
      }
    }
  }

  // 2. Economics from the provider payload (for swaps/typed-data/provider
  //    authorizations). The payload is provider-produced and immutable.
  if (input.payload) {
    const payload = input.payload;
    const readAddress = (key: string): string | undefined => {
      const value = payload[key];
      if (typeof value !== "string") return undefined;
      try {
        return getAddress(value);
      } catch {
        return value;
      }
    };
    const readBigint = (key: string): bigint | undefined => {
      const value = payload[key];
      if (typeof value === "string" && DECIMAL_RE.test(value)) return BigInt(value);
      if (typeof value === "string" && HEX_RE.test(value)) return BigInt(value);
      return undefined;
    };
    const sellToken = readAddress("sellToken") ?? readAddress("sourceToken");
    const buyToken = readAddress("buyToken") ?? readAddress("destinationToken");
    const sellAmount = readBigint("sellAmount") ?? readBigint("sourceAmount");
    const buyAmount = readBigint("buyAmount") ?? readBigint("expectedDestinationAmount");
    const minBuy = readBigint("minimumBuyAmount") ?? readBigint("minimumDestinationAmount");
    const maxSell = readBigint("maximumSellAmount");
    if (sellToken && sellAmount !== undefined) {
      inputToken = sellToken;
      inputMaximum = (maxSell ?? sellAmount).toString();
      erc20Flows.push({ token: sellToken, amount: sellAmount.toString(), from: executionAccount });
    }
    if (buyToken) {
      outputToken = buyToken;
      outputMinimum = (minBuy ?? buyAmount)?.toString();
    }
    if (typeof payload["spender"] === "string") {
      try {
        spenderOverride = getAddress(payload["spender"]);
        spenders.add(spenderOverride);
      } catch {
        // ignore malformed provider field
      }
    }
    if (typeof payload["approvalAmount"] === "string" && DECIMAL_RE.test(payload["approvalAmount"])) {
      allowanceOverride = payload["approvalAmount"];
      const approvalToken = readAddress("approvalToken");
      if (approvalToken && spenderOverride) {
        allowanceChanges.push({
          token: approvalToken,
          spender: spenderOverride,
          amount: allowanceOverride,
          unlimited: BigInt(allowanceOverride) === UNLIMITED_ALLOWANCE,
          source: "provider_payload",
        });
      }
    }
    if (typeof payload["recipient"] === "string") {
      try {
        recipients.add(getAddress(payload["recipient"]));
      } catch {
        // ignore
      }
    }
    if (typeof payload["destinationChainId"] === "number") bridgeDestinationChainId = payload["destinationChainId"];
  }

  // 3. Explicit proposal-level economics (server-written only — never the LLM).
  if (input.additional) {
    inputToken = normalizeAddress(input.additional.inputToken) ?? inputToken;
    inputMaximum = input.additional.inputMaximum ?? inputMaximum;
    outputToken = normalizeAddress(input.additional.outputToken) ?? outputToken;
    outputMinimum = input.additional.outputMinimum ?? outputMinimum;
    bridgeDestinationChainId = input.additional.bridgeDestinationChainId ?? bridgeDestinationChainId;
    const additionalSpender = normalizeAddress(input.additional.spender);
    if (additionalSpender) {
      spenders.add(additionalSpender);
      spenderOverride = additionalSpender;
    }
    if (input.additional.allowanceChange && spenderOverride) {
      allowanceChanges.push({
        token: inputToken ?? "",
        spender: spenderOverride,
        amount: input.additional.allowanceChange,
        unlimited: BigInt(input.additional.allowanceChange) === UNLIMITED_ALLOWANCE,
        source: "proposal",
      });
    }
  }

  const recipient = normalizeAddress(input.recipient);
  if (recipient) recipients.add(recipient);

  return {
    chainId: input.chainId,
    actionClass: input.actionClass,
    kind: input.kind,
    ...(input.protocol ? { protocol: input.protocol } : {}),
    ...(input.target ? { target: normalizeAddress(input.target) ?? input.target } : {}),
    executionAccount,
    nativeFlows,
    erc20Flows,
    recipients: [...recipients],
    spenders: [...spenders],
    allowanceChanges,
    ...(inputToken ? { inputToken } : {}),
    ...(inputMaximum ? { inputMaximum } : {}),
    ...(outputToken ? { outputToken } : {}),
    ...(outputMinimum ? { outputMinimum } : {}),
    ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
    ...(bridgeDestinationChainId ? { bridgeDestinationChainId } : {}),
    riskClass: "medium",
    restrictedCapabilities: [...(input.inherentRestricted ?? [])],
    unverifiedTarget: false,
    ...(input.quote ? { quote: input.quote } : {}),
  };
}
