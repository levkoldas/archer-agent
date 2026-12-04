/**
 * Chain policy (§16). A separate chain_policy — never the brokerage
 * tradingPolicy. Unknown contracts never become autonomously executable
 * merely because the user interacted with them once; delegated/autonomous
 * mutation requires an explicit allowlist match.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { db, schema } from "@robinhood-agent/db";
import { getEnv } from "@robinhood-agent/config";
import { ChainPolicyError } from "@robinhood-agent/chain";
import { canonicalSerialize, hashHex } from "./digest.js";
import type { ChainRiskClass } from "./risk.js";

type ChainPolicyRow = typeof schema.chainPolicy.$inferSelect;

export type ChainPolicyClass =
  | "transfer"
  | "swap"
  | "token_approval"
  | "bridge"
  | "liquidity"
  | "lending"
  | "borrowing"
  | "perpetuals"
  | "contract_call"
  | "contract_deployment"
  | "token_launch";

interface ChainPolicyEvaluationContext {
  chainId: number;
  actionClass: ChainPolicyClass;
  protocol?: string;
  target?: string;
  recipient?: string;
  spender?: string;
  token?: string;
  nativeValueWei?: bigint;
  tokenAmount?: string;
  gasEstimateWei?: bigint;
  slippageBps?: number;
  allowance?: string;
  destinationChainId?: number;
  autonomous?: boolean;
  sessionExpiresAt?: Date;
  riskClass?: ChainRiskClass;
}

export interface PolicyDenial {
  code: string;
  message: string;
  reason: string;
}

const UNLIMITED_ALLOWANCE = (1n << 256n) - 1n;

/** True when an allowance string means "infinite approval". */
function isUnlimitedAllowance(value: string): boolean {
  try {
    const amount = BigInt(value);
    return amount >= UNLIMITED_ALLOWANCE;
  } catch {
    return /unlimited|infinite|max/i.test(value);
  }
}

export function policySnapshot(policy: ChainPolicyRow): Record<string, unknown> {
  return {
    mode: policy.mode,
    mainnetEnabled: policy.mainnetEnabled,
    allowTransfers: policy.allowTransfers,
    allowSwaps: policy.allowSwaps,
    allowTokenApprovals: policy.allowTokenApprovals,
    allowBridges: policy.allowBridges,
    allowLiquidity: policy.allowLiquidity,
    allowLending: policy.allowLending,
    allowBorrowing: policy.allowBorrowing,
    allowPerpetuals: policy.allowPerpetuals,
    allowContractCalls: policy.allowContractCalls,
    allowContractDeployment: policy.allowContractDeployment,
    maximumNativePerAction: policy.maximumNativePerAction,
    maximumNativePerDay: policy.maximumNativePerDay,
    maximumTokenAmounts: policy.maximumTokenAmounts,
    maximumGas: policy.maximumGas,
    maximumSlippageBps: policy.maximumSlippageBps,
    recipientAllowlist: policy.recipientAllowlist,
    contractAllowlist: policy.contractAllowlist,
    protocolAllowlist: policy.protocolAllowlist,
    tokenAllowlist: policy.tokenAllowlist,
    tokenDenylist: policy.tokenDenylist,
    maximumAllowance: policy.maximumAllowance,
    maximumAllowanceTokens: policy.maximumAllowanceTokens,
    neverInfiniteApproval: policy.neverInfiniteApproval,
    unlimitedApprovalsAllowed: policy.unlimitedApprovalsAllowed,
    autonomousActionAllowlist: policy.autonomousActionAllowlist,
    sessionMaximumDurationSeconds: policy.sessionMaximumDurationSeconds,
    allowedDestinationChains: policy.allowedDestinationChains,
    highValueFinalityThreshold: policy.highValueFinalityThreshold,
    stockTokenEligibilityRequired: policy.stockTokenEligibilityRequired,
    perpetualEligibilityRequired: policy.perpetualEligibilityRequired,
    enforcedVersion: policy.enforcedVersion,
  };
}

export function policyHash(policy: ChainPolicyRow): string {
  return hashHex(canonicalSerialize(policySnapshot(policy)));
}

export async function currentChainPolicy(
  userId: string,
  executor?: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
): Promise<ChainPolicyRow> {
  const dbx = executor ?? db;
  let policy = (await dbx.select().from(schema.chainPolicy).where(eq(schema.chainPolicy.userId, userId)).limit(1))[0];
  if (!policy) {
    const env = getEnv();
    [policy] = await dbx
      .insert(schema.chainPolicy)
      .values({
        userId,
        mode: "confirm_all",
        mainnetEnabled: true,
        maximumSlippageBps: env.CHAIN_DEFAULT_MAX_SLIPPAGE_BPS,
        ...(env.CHAIN_DEFAULT_MAX_GAS_ETH ? { maximumGas: env.CHAIN_DEFAULT_MAX_GAS_ETH } : {}),
        ...(env.CHAIN_HIGH_VALUE_FINALITY_THRESHOLD_USD
          ? { highValueFinalityThreshold: env.CHAIN_HIGH_VALUE_FINALITY_THRESHOLD_USD }
          : {}),
        enforcedVersion: env.CHAIN_POLICY_VERSION,
      })
      .returning();
  }
  if (!policy) throw new ChainPolicyError("Chain policy could not be initialized", "policy_missing");
  return policy;
}

// Token launch is deliberately absent: it is a native chain action, not an
// Archer-gated capability. It still passes the shared network, allowlist,
// value, gas, approval, and autonomous-execution policy checks below.
const CLASS_TO_FIELD: Partial<Record<ChainPolicyClass, keyof ChainPolicyRow>> = {
  transfer: "allowTransfers",
  swap: "allowSwaps",
  token_approval: "allowTokenApprovals",
  bridge: "allowBridges",
  liquidity: "allowLiquidity",
  lending: "allowLending",
  borrowing: "allowBorrowing",
  perpetuals: "allowPerpetuals",
  contract_call: "allowContractCalls",
  contract_deployment: "allowContractDeployment",
};

/**
 * Evaluate a normalized action against the current policy. Returns a denial
 * or null when allowed. Deterministic; no LLM involvement.
 */
export function evaluateChainPolicy(
  policy: ChainPolicyRow,
  context: ChainPolicyEvaluationContext,
): PolicyDenial | null {
  if (!policy.mainnetEnabled && context.chainId === 4663) {
    return { code: "mainnet_disabled", message: "Mainnet chain actions are disabled by policy", reason: "network" };
  }
  if (context.chainId !== 4663) {
    return { code: "unsupported_chain", message: "Chain is not enabled by policy", reason: "network" };
  }
  const field = CLASS_TO_FIELD[context.actionClass];
  if (field && !policy[field]) {
    return {
      code: `class_disabled`,
      message: `${context.actionClass} is disabled by policy`,
      reason: "action_class",
    };
  }
  if (context.recipient && policy.recipientAllowlist.length > 0) {
    const recipient = context.recipient.toLowerCase();
    if (!policy.recipientAllowlist.some((address) => address.toLowerCase() === recipient)) {
      return {
        code: "recipient_not_allowed",
        message: "Recipient is not in the policy allowlist",
        reason: "recipient",
      };
    }
  }
  if (context.protocol && policy.protocolAllowlist.length > 0 && !policy.protocolAllowlist.includes(context.protocol)) {
    return { code: "protocol_not_allowed", message: "Protocol is not in the policy allowlist", reason: "protocol" };
  }
  if (context.target && policy.contractAllowlist.length > 0) {
    const target = context.target.toLowerCase();
    if (!policy.contractAllowlist.some((address) => address.toLowerCase() === target)) {
      return {
        code: "contract_not_allowed",
        message: "Target contract is not in the policy allowlist",
        reason: "contract",
      };
    }
  }
  if (context.token && policy.tokenDenylist.length > 0) {
    const token = context.token.toLowerCase();
    if (policy.tokenDenylist.some((address) => address.toLowerCase() === token)) {
      return { code: "token_denied", message: "Token is denied by policy", reason: "token" };
    }
  }
  if (context.token && policy.tokenAllowlist.length > 0) {
    const token = context.token.toLowerCase();
    if (!policy.tokenAllowlist.some((address) => address.toLowerCase() === token)) {
      return { code: "token_not_allowed", message: "Token is not in the policy allowlist", reason: "token" };
    }
  }
  if (
    context.slippageBps !== undefined &&
    policy.maximumSlippageBps > 0 &&
    context.slippageBps > policy.maximumSlippageBps
  ) {
    return {
      code: "slippage_limit",
      message: "Slippage exceeds the configured maximum",
      reason: "slippage",
    };
  }
  if (context.destinationChainId !== undefined && policy.allowedDestinationChains.length > 0) {
    if (!policy.allowedDestinationChains.includes(context.destinationChainId)) {
      return { code: "destination_chain_denied", message: "Destination chain is not allowed", reason: "destination" };
    }
  }
  if (policy.maximumNativePerAction && context.nativeValueWei !== undefined) {
    const weiPerEth = new Decimal(10).pow(18);
    const nativeEth = new Decimal(context.nativeValueWei.toString()).div(weiPerEth);
    if (nativeEth.gt(new Decimal(policy.maximumNativePerAction))) {
      return { code: "native_limit", message: "Native value exceeds the per-action limit", reason: "native_limit" };
    }
  }
  if (context.allowance && policy.maximumAllowance && !policy.unlimitedApprovalsAllowed) {
    const allowance = new Decimal(context.allowance);
    if (allowance.gt(new Decimal(policy.maximumAllowance))) {
      return {
        code: "allowance_limit",
        message: "Approval amount exceeds the configured maximum",
        reason: "allowance",
      };
    }
  }
  // Token-aware allowance ceilings: maximumAllowanceTokens[token] is in base
  // units, so "infinite approval" cannot be hidden behind a generic money cap.
  if (context.allowance && context.token && policy.maximumAllowanceTokens) {
    const ceiling = policy.maximumAllowanceTokens[context.token.toLowerCase()];
    if (ceiling !== undefined) {
      try {
        if (BigInt(context.allowance) > BigInt(ceiling)) {
          return {
            code: "allowance_token_limit",
            message: "Approval amount exceeds the token-specific maximum",
            reason: "allowance",
          };
        }
      } catch {
        return { code: "allowance_malformed", message: "Approval amount is malformed", reason: "allowance" };
      }
    }
  }
  // Explicit "never infinite approval" — enforced independently of any numeric
  // maximum. The policy's unlimitedApprovalsAllowed flag is the single opt-in.
  if (context.allowance && !policy.unlimitedApprovalsAllowed && isUnlimitedAllowance(context.allowance)) {
    return {
      code: "infinite_approval_forbidden",
      message: "Infinite approval is forbidden by policy",
      reason: "allowance",
    };
  }
  // Maximum gas (in ETH) against the estimated execution cost.
  if (context.gasEstimateWei !== undefined && policy.maximumGas) {
    const weiPerEth = new Decimal(10).pow(18);
    const costEth = new Decimal(context.gasEstimateWei.toString()).div(weiPerEth);
    if (costEth.gt(new Decimal(policy.maximumGas))) {
      return {
        code: "gas_limit",
        message: "Estimated gas cost exceeds the configured maximum",
        reason: "gas",
      };
    }
  }
  // Risk-class gating: critical-risk actions are never autonomously delegated.
  if (context.autonomous && context.riskClass === "critical") {
    return {
      code: "critical_risk_not_autonomous",
      message: "Critical-risk actions cannot be executed autonomously",
      reason: "risk_class",
    };
  }
  if (context.autonomous) {
    if (policy.mode !== "delegated_limited") {
      return {
        code: "autonomous_disabled",
        message: "Delegated/autonomous execution is disabled by policy",
        reason: "autonomous",
      };
    }
    if (!context.protocol || !policy.autonomousActionAllowlist.includes(context.protocol)) {
      return {
        code: "autonomous_not_allowed",
        message: "This action is not in the autonomous action allowlist",
        reason: "autonomous",
      };
    }
  }
  return null;
}

/** Persist a denial audit event. */
export async function recordPolicyDenial(
  userId: string,
  intentId: string,
  denial: PolicyDenial,
  policyVersion: number,
  executor?: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
): Promise<void> {
  const dbx = executor ?? db;
  await dbx.insert(schema.auditEvent).values({
    userId,
    actorType: "system",
    eventType: "chain.policy_denied",
    entityType: "chain_action_intent",
    entityId: intentId,
    metadataRedacted: { code: denial.code, reason: denial.reason, policyVersion },
  });
}

export const chainPolicyUpdateSchema = z
  .object({
    mode: z.enum(["confirm_all", "delegated_limited"]),
    mainnetEnabled: z.boolean().default(true),
    allowTransfers: z.boolean().default(true),
    allowSwaps: z.boolean().default(true),
    allowTokenApprovals: z.boolean().default(true),
    allowBridges: z.boolean().default(false),
    allowLiquidity: z.boolean().default(false),
    allowLending: z.boolean().default(false),
    allowBorrowing: z.boolean().default(false),
    allowPerpetuals: z.boolean().default(false),
    allowContractCalls: z.boolean().default(false),
    allowContractDeployment: z.boolean().default(false),
    maximumNativePerAction: z.string().optional(),
    maximumNativePerDay: z.string().optional(),
    maximumTokenAmounts: z.record(z.string(), z.string()).optional(),
    maximumGas: z.string().optional(),
    maximumSlippageBps: z.number().int().min(0).max(10_000).default(100),
    maximumAllowance: z.string().optional(),
    maximumAllowanceTokens: z.record(z.string(), z.string()).optional(),
    neverInfiniteApproval: z.boolean().default(true),
    unlimitedApprovalsAllowed: z.boolean().default(false),
    recipientAllowlist: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).default([]),
    contractAllowlist: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).default([]),
    protocolAllowlist: z.array(z.string()).default([]),
    tokenAllowlist: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).default([]),
    tokenDenylist: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).default([]),
    autonomousActionAllowlist: z.array(z.string()).default([]),
    sessionMaximumDurationSeconds: z.number().int().min(60).max(31_536_000).optional(),
    allowedDestinationChains: z.array(z.number().int()).default([]),
    highValueFinalityThreshold: z.string().optional(),
    stockTokenEligibilityRequired: z.boolean().default(true),
    perpetualEligibilityRequired: z.boolean().default(true),
    riskAcknowledged: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    const increasingAuthority = value.mode === "delegated_limited" || value.unlimitedApprovalsAllowed;
    if (increasingAuthority && !value.riskAcknowledged) {
      ctx.addIssue({
        code: "custom",
        path: ["riskAcknowledged"],
        message: "explicit risk acknowledgement is required to increase delegated authority",
      });
    }
  });
type ChainPolicyUpdate = z.infer<typeof chainPolicyUpdateSchema>;

/** Update the user's chain policy with a version bump (§16). */
export async function updateChainPolicy(userId: string, raw: ChainPolicyUpdate): Promise<ChainPolicyRow> {
  const parsed = chainPolicyUpdateSchema.parse(raw);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chain-user:${userId}`}, 0))`);
    const current = await currentChainPolicy(userId, tx);
    const [updated] = await tx
      .update(schema.chainPolicy)
      .set({
        mode: parsed.mode,
        mainnetEnabled: parsed.mainnetEnabled,
        allowTransfers: parsed.allowTransfers,
        allowSwaps: parsed.allowSwaps,
        allowTokenApprovals: parsed.allowTokenApprovals,
        allowBridges: parsed.allowBridges,
        allowLiquidity: parsed.allowLiquidity,
        allowLending: parsed.allowLending,
        allowBorrowing: parsed.allowBorrowing,
        allowPerpetuals: parsed.allowPerpetuals,
        allowContractCalls: parsed.allowContractCalls,
        allowContractDeployment: parsed.allowContractDeployment,
        maximumNativePerAction: parsed.maximumNativePerAction ?? null,
        maximumNativePerDay: parsed.maximumNativePerDay ?? null,
        maximumTokenAmounts: parsed.maximumTokenAmounts ?? {},
        maximumGas: parsed.maximumGas ?? null,
        maximumSlippageBps: parsed.maximumSlippageBps,
        maximumAllowance: parsed.maximumAllowance ?? null,
        maximumAllowanceTokens: parsed.maximumAllowanceTokens ?? {},
        neverInfiniteApproval: parsed.neverInfiniteApproval,
        unlimitedApprovalsAllowed: parsed.unlimitedApprovalsAllowed,
        recipientAllowlist: parsed.recipientAllowlist,
        contractAllowlist: parsed.contractAllowlist,
        protocolAllowlist: parsed.protocolAllowlist,
        tokenAllowlist: parsed.tokenAllowlist,
        tokenDenylist: parsed.tokenDenylist,
        autonomousActionAllowlist: parsed.autonomousActionAllowlist,
        sessionMaximumDurationSeconds: parsed.sessionMaximumDurationSeconds ?? current.sessionMaximumDurationSeconds,
        allowedDestinationChains: parsed.allowedDestinationChains,
        highValueFinalityThreshold: parsed.highValueFinalityThreshold ?? null,
        stockTokenEligibilityRequired: parsed.stockTokenEligibilityRequired,
        perpetualEligibilityRequired: parsed.perpetualEligibilityRequired,
        enforcedVersion: sql`${schema.chainPolicy.enforcedVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(schema.chainPolicy.userId, userId))
      .returning();
    if (!updated) throw new Error("Unable to persist chain policy");
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "user",
      eventType: "chain_policy.updated",
      entityType: "chain_policy",
      entityId: userId,
      metadataRedacted: {
        priorVersion: current.enforcedVersion,
        newVersion: updated.enforcedVersion,
        mode: updated.mode,
        unlimitedApprovalsAllowed: updated.unlimitedApprovalsAllowed,
      },
    });
    return updated;
  });
}

export { and, eq, inArray };
