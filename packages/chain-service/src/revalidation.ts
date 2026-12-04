/**
 * Just-in-time revalidation (§13.6, §14). Quotes, allowances, sessions,
 * policy and protocol deployments are time/state dependent. Before a signing
 * payload is generated and again before application-side relay, the action is
 * revalidated against current state:
 *  - quote expiry, approval expiry and provider authorization expiry;
 *  - current policy version;
 *  - current eligibility;
 *  - live execution account/session;
 *  - allowance/balance prerequisites;
 *  - protocol deployment/codehash identity;
 *  - fresh execution-equivalent simulation;
 *  - provider fillability.
 *
 * A stale quote never reaches the wallet.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { getChainClients, planFromStorage } from "@robinhood-agent/chain";
import type { ChainNetwork, ExecutionPlan } from "@robinhood-agent/chain";
import { ChainApprovalExpiredError, ChainApprovalMismatchError } from "@robinhood-agent/chain";
import { ARCHER_LIQUIDITY_LAUNCHER_ABI } from "@robinhood-agent/robinhood-chain";
import { currentChainPolicy } from "./policy.js";
import { requireEligibility, type ChainRestrictedCapability } from "./eligibility.js";
import { simulateExecutionPlan, codehashOf, type SimulationEvidence } from "./simulation.js";
import { resolveExecutionCapability } from "./capability.js";
import type { ChainActionIntentRow } from "./intents.js";

interface RevalidationFailure {
  code: string;
  message: string;
}

interface RevalidationResult {
  ok: boolean;
  failures: RevalidationFailure[];
}

const MAX_STALE_BLOCKS = 20n;

function planFromIntent(intent: ChainActionIntentRow): ExecutionPlan {
  return planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
}

function restrictedCapabilitiesOf(intent: ChainActionIntentRow): ChainRestrictedCapability[] {
  const facts = intent.assetFlows as { restrictedCapabilities?: ChainRestrictedCapability[] } | null;
  const persisted = (intent.normalizedPayload as { eligibility?: unknown }).eligibility;
  const capabilities = facts?.restrictedCapabilities ?? [];
  if (persisted === "stock_token_acquisition" && !capabilities.includes("stock_token_acquisition")) {
    capabilities.push("stock_token_acquisition");
  }
  if (persisted === "perpetuals" && !capabilities.includes("perpetuals")) {
    capabilities.push("perpetuals");
  }
  return capabilities;
}

/**
 * Revalidate an approved action immediately before signing or relay. Throws a
 * ChainApprovalMismatchError / ChainApprovalExpiredError on any material
 * change so the caller regenerates the approval instead of signing stale
 * material.
 */
export async function revalidateBeforeSigning(
  userId: string,
  intentId: string,
  network: ChainNetwork,
): Promise<RevalidationResult> {
  const intent = (
    await db
      .select()
      .from(schema.chainActionIntent)
      .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
      .limit(1)
  )[0];
  if (!intent) throw new Error("Chain action intent does not exist");
  const failures: RevalidationFailure[] = [];
  const now = new Date();

  // 1. Quote expiry.
  if (intent.quoteExpiresAt && intent.quoteExpiresAt <= now) {
    failures.push({ code: "quote_expired", message: "The provider quote has expired; request a fresh quote." });
  }

  // 2. Approval expiry.
  if (intent.approvalExpiresAt && intent.approvalExpiresAt <= now) {
    failures.push({ code: "approval_expired", message: "The approval has expired; re-prepare the action." });
  }
  if (!intent.approvalDigest || !intent.approvalExpiresAt) {
    failures.push({ code: "no_approval_digest", message: "The action has no bound approval digest." });
  }

  // 3. Policy version.
  const policy = await currentChainPolicy(userId);
  if (policy.enforcedVersion !== intent.policyVersion) {
    failures.push({ code: "policy_changed", message: "The chain policy changed; a new preparation is required." });
  }

  // 4. Eligibility (from persisted facts — never model annotations).
  const capabilities = restrictedCapabilitiesOf(intent);
  for (const capability of capabilities) {
    try {
      await requireEligibility(userId, capability);
    } catch {
      failures.push({ code: "eligibility_changed", message: `Eligibility for ${capability} is no longer verified.` });
    }
  }

  // 5. Execution account / session liveness.
  const capability =
    intent.actionClass === "token_launch"
      ? await (async () => {
          const { resolveExternalWalletExecutionAccount } = await import("./capability.js");
          const account = await resolveExternalWalletExecutionAccount(userId, intent.chainId);
          return account
            ? { executionAccountId: account.id, state: "wallet_signature_required" as const }
            : { executionAccountId: undefined, state: "no_execution_wallet" as const };
        })()
      : await resolveExecutionCapability(userId, intent.chainId);
  if (intent.executionAccountId && capability.executionAccountId !== intent.executionAccountId) {
    failures.push({
      code: "execution_account_changed",
      message: "The bound execution account is no longer the live execution capability.",
    });
  }

  // 6. Protocol deployment / codehash identity. Codehash reads are issued
  // concurrently for every target and memoized (short TTL) so the fresh
  // simulation in step 7 does not re-fetch the same bytecode.
  const evidence = intent.simulationEvidence as SimulationEvidence | null;
  if (evidence?.targetCodehashes) {
    const plan = planFromIntent(intent);
    const targets = planTargets(plan);
    const codehashes = await Promise.all(
      targets.map(async (target) => {
        const stored = evidence.targetCodehashes?.[target.toLowerCase()];
        if (!stored) return undefined;
        const current = await codehashOf(network, target as `0x${string}`).catch(() => null);
        return { target, stored, current };
      }),
    );
    for (const entry of codehashes) {
      if (entry && entry.current !== entry.stored) {
        failures.push({
          code: "protocol_deployment_changed",
          message: `Protocol contract ${entry.target.slice(0, 10)}… changed since simulation; re-quote and re-approve.`,
        });
      }
    }
  }

  // 7. Fresh execution-equivalent simulation.
  if (evidence && (evidence.mode === "not_verifiable" || evidence.blockNumber === undefined)) {
    failures.push({
      code: "simulation_not_verifiable",
      message: "The action cannot be execution-verified; autonomous execution is unavailable.",
    });
  } else {
    const currentBlock = await getChainClients(network).public.getBlockNumber({ cacheTime: 0 }).catch(() => null);
    const simulatedBlock = evidence?.blockNumber ? BigInt(evidence.blockNumber) : null;
    const stale =
      evidence === null ||
      simulatedBlock === null ||
      currentBlock === null ||
      currentBlock - simulatedBlock > MAX_STALE_BLOCKS;
    if (stale) {
      try {
        const plan = planFromIntent(intent);
        const executionAccountAddress = await boundExecutionAccountAddress(userId, intent);
        const fresh = await simulateExecutionPlan(
          network,
          plan,
          executionAccountAddress,
          intent.kind === "instant_token_launch"
            ? { transactionAbi: ARCHER_LIQUIDITY_LAUNCHER_ABI }
            : {},
        );
        if (!fresh.success) {
          failures.push({
            code: "simulation_reverted",
            message: fresh.revertReason ?? "Fresh simulation reverted.",
          });
        } else {
          await db
            .update(schema.chainActionIntent)
            .set({ simulationEvidence: fresh, simulationPayload: fresh, updatedAt: now })
            .where(eq(schema.chainActionIntent.id, intent.id));
        }
      } catch (error) {
        failures.push({
          code: "simulation_failed",
          message: error instanceof Error ? error.message.slice(0, 300) : String(error),
        });
      }
    }
  }

  // 8. Live approval row with the matching digest.
  const approval = (
    await db
      .select()
      .from(schema.chainActionApproval)
      .where(
        and(
          eq(schema.chainActionApproval.chainActionIntentId, intentId),
          eq(schema.chainActionApproval.status, "approved"),
        ),
      )
      .orderBy(schema.chainActionApproval.decidedAt)
      .limit(1)
  )[0];
  if (!approval || approval.boundDigest !== intent.approvalDigest) {
    failures.push({ code: "approval_digest_mismatch", message: "The stored approval does not match the action digest." });
  }
  if (approval && approval.expiresAt <= now) {
    failures.push({ code: "approval_expired", message: "The approval row has expired." });
  }

  // 9. Allowance/balance prerequisites against CURRENT onchain state. The
  //     exchange may have spent the allowance or the balance may have moved
  //     since simulation; a definitively insufficient prerequisite blocks the
  //     signature rather than sending a transaction destined to revert.
  const facts = intent.assetFlows as {
    inputMaximum?: string;
    inputToken?: string;
    spenders?: string[];
    nativeFlows?: Array<{ valueWei: string }>;
  } | null;
  const executionAccount = await boundExecutionAccountAddress(userId, intent).catch(() => null);
  if (facts && executionAccount) {
    if (facts.inputMaximum && facts.inputToken && facts.spenders && facts.spenders[0]) {
      try {
        const { readErc20Allowance } = await import("@robinhood-agent/chain");
        const allowance = await readErc20Allowance(
          network,
          facts.inputToken as `0x${string}`,
          executionAccount,
          facts.spenders[0] as `0x${string}`,
        );
        if (allowance < BigInt(facts.inputMaximum)) {
          failures.push({
            code: "allowance_insufficient",
            message: "The current ERC-20 allowance no longer covers the action amount; re-approve before signing.",
          });
        }
      } catch {
        failures.push({ code: "allowance_unavailable", message: "Current allowance could not be verified; retry before signing." });
      }
    }
    if (facts.nativeFlows && facts.nativeFlows[0]) {
      try {
        const balance = await getChainClients(network).public.getBalance({ address: executionAccount });
        const required = BigInt(facts.nativeFlows[0].valueWei);
        if (balance < required) {
          failures.push({
            code: "balance_insufficient",
            message: "The execution account balance is below the required native value.",
          });
        }
      } catch {
        failures.push({ code: "balance_unavailable", message: "Current balance could not be verified; retry before signing." });
      }
    }
  }

  // 10. Token-launch-specific deployment, predicted-address, exact calldata,
  // simulation-age, wallet, and gas-reserve invariants.
  if (intent.kind === "instant_token_launch") {
    try {
      const { revalidateTokenLaunchBeforeSigning } = await import("./token-launch.js");
      await revalidateTokenLaunchBeforeSigning(userId, intent.id, network);
    } catch (error) {
      failures.push({
        code: error instanceof Error && "code" in error ? String(error.code) : "token_launch_revalidation_failed",
        message: error instanceof Error ? error.message : "Token launch revalidation failed.",
      });
    }
  }

  if (failures.length > 0) {
    const first = failures[0] as RevalidationFailure;
    if (first.code === "approval_expired" || first.code === "approval_digest_mismatch") {
      throw new ChainApprovalExpiredError(first.message);
    }
    throw new ChainApprovalMismatchError(first.message);
  }
  return { ok: true, failures: [] };
}

async function boundExecutionAccountAddress(
  userId: string,
  intent: ChainActionIntentRow,
): Promise<`0x${string}`> {
  if (!intent.executionAccountId) {
    throw new Error("Intent has no bound execution account");
  }
  const account = (
    await db
      .select({ address: schema.chainExecutionAccount.address })
      .from(schema.chainExecutionAccount)
      .where(
        and(
          eq(schema.chainExecutionAccount.id, intent.executionAccountId),
          eq(schema.chainExecutionAccount.userId, userId),
        ),
      )
      .limit(1)
  )[0];
  if (!account) throw new Error("The bound execution account is unavailable");
  return account.address as `0x${string}`;
}

function planTargets(plan: ExecutionPlan): string[] {
  switch (plan.type) {
    case "transaction":
      return [plan.to];
    case "batch_transaction":
      return plan.calls.map((call) => call.to);
    case "bridge":
      return [plan.sourceCall.to, plan.sourceToken];
    case "user_operation":
      return plan.calls.map((call) => call.to);
    default:
      return [];
  }
}

export { and, eq, sql };
