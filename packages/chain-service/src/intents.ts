/**
 * Chain action intent lifecycle (§13, §15.2). Every mutation becomes an
 * application-owned intent with an immutable normalized payload, a persisted
 * execution-equivalent simulation, policy snapshot and a canonical
 * approval-bound digest (`approvalDigest = H(canonical ActionApprovalMaterial)`).
 *
 * The LLM references provider/build output only by opaque `proposalId`; the
 * authoritative plan and `ActionFacts` are re-derived server-side from the
 * immutable proposal snapshot. If anything material changes after approval,
 * the approval is invalidated and regenerated.
 */
import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { db, schema, writeNotification } from "@robinhood-agent/db";
import { Conflict, DomainError } from "@robinhood-agent/shared";
import { getChainClients } from "@robinhood-agent/chain/client";
import { ChainApprovalExpiredError, ChainApprovalMismatchError } from "@robinhood-agent/chain/errors";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import { planFromStorage, planHash, planToStorage, type ExecutionPlan } from "@robinhood-agent/chain/plans";
import { ARCHER_LIQUIDITY_LAUNCHER_ABI } from "@robinhood-agent/robinhood-chain";
import { getStockTokenByAddress } from "@robinhood-agent/robinhood-chain/stock-tokens";
import { Decimal } from "decimal.js";
import { getAddress } from "viem";
import { CHAIN_ACTION_APPROVAL_TTL_SECONDS } from "@robinhood-agent/config";
import { chainApprovalDigest, planInputHash, type ChainApprovalMaterial } from "./digest.js";
import {
  currentChainPolicy,
  evaluateChainPolicy,
  policyHash,
  policySnapshot,
  recordPolicyDenial,
  type ChainPolicyClass,
  type PolicyDenial,
} from "./policy.js";
import { requireEligibility, type ChainRestrictedCapability } from "./eligibility.js";
import { consumeChainProposal } from "./proposals.js";
import { deriveActionFacts, type ActionFacts } from "./facts.js";
import { classifyActionRisk } from "./risk.js";
import { simulateExecutionPlan, type SimulationEvidence } from "./simulation.js";
import { reserveSpend, releaseSpendReservations, releaseSpendReservationsForIntents, reservedSpendForPeriod } from "./reservations.js";

export type ChainActionIntentRow = typeof schema.chainActionIntent.$inferSelect;

type Db = typeof db;
export type ChainServiceTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Tx = ChainServiceTransaction;

async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

async function assertCurrentAutomationRun(
  tx: Tx, userId: string, runId: string | null | undefined, phase: "evaluating" | "triggered" = "evaluating",
): Promise<void> {
  if (!runId) throw new Conflict("Automation action has no evaluation run");
  const [run] = await tx.select({ id: schema.automationRun.id }).from(schema.automationRun)
    .innerJoin(schema.automation, eq(schema.automation.id, schema.automationRun.automationId))
    .where(and(
      eq(schema.automationRun.id, runId), eq(schema.automation.userId, userId),
      eq(schema.automationRun.status, phase),
      phase === "evaluating"
        ? and(eq(schema.automation.status, "active"), eq(schema.automation.nextEvaluationAt, schema.automationRun.scheduledFor))
        : inArray(schema.automation.status, ["active", "completed"]),
      eq(schema.automation.currentVersion, schema.automationRun.automationVersion),
    )).for("update", { of: schema.automation });
  if (!run) throw new Conflict("Automation changed during preparation");
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface ChainActionInput {
  chainId: number;
  executionAccountId?: string;
  actionClass: ChainPolicyClass;
  kind: string;
  schemaVersion?: number;
  protocol?: string;
  target?: string;
  plan: ExecutionPlan;
  /** Server-derived ActionFacts (set by proposal consumption). */
  assetFlows?: unknown;
  quote?: {
    provider: string;
    quoteId?: string;
    payload: unknown;
    expiresAt?: Date;
  };
  eligibility?: ChainRestrictedCapability;
  clientIdempotencyKey?: string;
  source?: "chat" | "automation" | "direct_ui";
  runId?: string;
  conversationId?: string;
  automationRunId?: string;
  slippageBps?: number;
  recipient?: string;
  spender?: string;
  allowanceChange?: string;
  inputToken?: string;
  inputMaximum?: string;
  outputToken?: string;
  outputMinimum?: string;
  bridgeDestinationChainId?: number;
  correlationId?: string;
  /** UI/audit origin surface, e.g. "terminal" (§37 of the Terminal spec). */
  originSurface?: string;
  /** Non-execution origin metadata (flowId, assetUid, side, …). */
  originMetadata?: Record<string, unknown>;
}

function rejectUnsupportedExecution(plan: ExecutionPlan): void {
  // EIP-5792 wallet_sendCalls is not implemented end-to-end by Archer
  // (no wallet_getCallsStatus verification path); wallet-native batches are
  // rejected at the boundary rather than advertised then blocked at signing.
  if (plan.type === "batch_transaction" && plan.walletNative === true) {
    throw new Error(
      "Wallet-native EIP-5792 batch execution is not supported by Archer; use the application batch path.",
    );
  }
}

export async function createChainActionIntentInTransaction(
  tx: ChainServiceTransaction,
  userId: string,
  input: ChainActionInput,
): Promise<ChainActionIntentRow> {
  const clientIdempotencyKey = input.clientIdempotencyKey ?? crypto.randomUUID();
  rejectUnsupportedExecution(input.plan);
  const eligibility = input.eligibility ?? (input.actionClass === "perpetuals" ? "perpetuals" : undefined);
  const normalizedMaterial = {
    plan: input.plan,
    kind: input.kind,
    schemaVersion: input.schemaVersion ?? 1,
    ...(eligibility ? { eligibility } : {}),
  };
  const normalizedHash = planInputHash(normalizedMaterial);
  if (input.source === "automation") await assertCurrentAutomationRun(tx, userId, input.automationRunId);
  const [created] = await tx
    .insert(schema.chainActionIntent)
    .values({
      userId,
      ...(input.executionAccountId ? { executionAccountId: input.executionAccountId } : {}),
      ...(input.automationRunId ? { automationRunId: input.automationRunId } : {}),
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(input.originSurface ? { originSurface: input.originSurface } : {}),
      ...(input.originMetadata ? { originMetadata: input.originMetadata } : {}),
      chainId: input.chainId,
      source: input.source ?? "chat",
      actionClass: input.actionClass,
      kind: input.kind,
      schemaVersion: input.schemaVersion ?? 1,
      protocol: input.protocol,
      target: input.target,
      planHash: planHash(input.plan),
      normalizedPayload: { plan: planToStorage(input.plan), ...(eligibility ? { eligibility } : {}) },
      normalizedHash,
      assetFlows: input.assetFlows,
      quoteProvider: input.quote?.provider,
      quoteId: input.quote?.quoteId,
      quotePayload: input.quote?.payload,
      quoteExpiresAt: input.quote?.expiresAt,
      status: "draft",
      clientIdempotencyKey,
      executionMode: "external_wallet",
      errorCode: null,
      errorMessage: null,
    })
    .returning();
  if (!created) throw new Error("Unable to create chain action intent");
  await tx.insert(schema.auditEvent).values({
    userId,
    actorType: "agent",
    eventType: "chain.intent.created",
    entityType: "chain_action_intent",
    entityId: created.id,
    metadataRedacted: {
      actionClass: created.actionClass,
      kind: created.kind,
      chainId: created.chainId,
      normalizedHash,
      planHash: created.planHash,
      idempotencyKey: clientIdempotencyKey,
      ...(eligibility ? { eligibility } : {}),
    },
  });
  return created;
}

export async function createChainActionIntent(userId: string, input: ChainActionInput): Promise<ChainActionIntentRow> {
  return db.transaction((tx) => createChainActionIntentInTransaction(tx, userId, input));
}

/**
 * Create an intent from an immutable proposal snapshot. The snapshot is
 * consumed transactionally; its plan and facts are authoritative.
 */
export async function createChainActionIntentFromProposal(
  userId: string,
  proposalId: string,
  input: Omit<ChainActionInput, "plan"> & {
    executionAccountAddress: string;
  },
): Promise<ChainActionIntentRow> {
  return db.transaction(async (tx) => {
    if (input.source === "automation") await assertCurrentAutomationRun(tx, userId, input.automationRunId);
    const idempotencyKey = input.clientIdempotencyKey ?? crypto.randomUUID();
    const proposal = await consumeChainProposal(tx, userId, proposalId, idempotencyKey, input.executionAccountAddress);
    if (!proposal.plan) {
      throw new Error("This proposal is informational only and cannot be executed.");
    }
    const plan = proposal.plan;
    rejectUnsupportedExecution(plan);
    const facts = deriveActionFacts({
      chainId: proposal.chainId,
      actionClass: proposal.actionClass,
      kind: proposal.kind,
      executionAccount: input.executionAccountAddress,
      plan,
      payload: proposal.payload,
      ...(proposal.slippageBps !== undefined && proposal.slippageBps !== null
        ? { slippageBps: proposal.slippageBps }
        : {}),
      ...(proposal.recipient ? { recipient: proposal.recipient } : {}),
      quote: {
        provider: proposal.provider,
        ...(proposal.quoteId ? { quoteId: proposal.quoteId } : {}),
        ...(proposal.expiresAt ? { expiresAt: proposal.expiresAt.toISOString() } : {}),
      },
    });
    const normalizedMaterial = { plan, kind: proposal.kind, schemaVersion: 1 };
    const normalizedHash = planInputHash(normalizedMaterial);
    const [created] = await tx
      .insert(schema.chainActionIntent)
      .values({
        userId,
        ...(input.executionAccountId ? { executionAccountId: input.executionAccountId } : {}),
        ...(input.automationRunId ? { automationRunId: input.automationRunId } : {}),
        ...(input.correlationId ? { correlationId: input.correlationId } : {}),
        ...(input.originSurface ? { originSurface: input.originSurface } : {}),
        ...(input.originMetadata ? { originMetadata: input.originMetadata } : {}),
        chainId: proposal.chainId,
        source: input.source ?? "chat",
        actionClass: proposal.actionClass,
        kind: proposal.kind,
        schemaVersion: 1,
        protocol: protocolOfPlan(plan),
        planHash: planHash(plan),
        normalizedPayload: { plan: planToStorage(plan) },
        normalizedHash,
        assetFlows: facts,
        quoteProvider: proposal.provider,
        quoteId: proposal.quoteId ?? undefined,
        quotePayload: proposal.payload,
        quoteExpiresAt: proposal.expiresAt ?? undefined,
        status: "draft",
        clientIdempotencyKey: idempotencyKey,
        executionMode: "external_wallet",
        errorCode: null,
        errorMessage: null,
      })
      .returning();
    if (!created) throw new Error("Unable to create chain action intent from proposal");
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "agent",
      eventType: "chain.intent.created",
      entityType: "chain_action_intent",
      entityId: created.id,
      metadataRedacted: {
        proposalId,
        actionClass: created.actionClass,
        kind: created.kind,
        normalizedHash,
        planHash: created.planHash,
      },
    });
    return created;
  });
}

function protocolOfPlan(plan: ExecutionPlan): string | undefined {
  if (plan.type === "bridge") return plan.provider;
  if (plan.type === "typed_data") return plan.relay?.provider;
  if (plan.type === "provider_authorization") return plan.provider;
  return undefined;
}

interface PreparationResult {
  intent: ChainActionIntentRow;
  status: ChainActionIntentRow["status"];
  denial?: PolicyDenial;
  digest?: string;
}

export interface PrepareChainActionContext {
  network: ChainNetwork;
  executionAccountAddress: string;
  slippageBps?: number;
  recipient?: string;
  spender?: string;
  allowanceChange?: string;
  inputToken?: string;
  inputMaximum?: string;
  outputToken?: string;
  outputMinimum?: string;
  bridgeDestinationChainId?: number;
  estimatedUsd?: string;
}

/**
 * Preparation pipeline (§13): derive facts, simulate execution-equivalently,
 * gate eligibility from facts, evaluate policy from facts, reserve spend
 * atomically, persist the immutable simulation, and compute the canonical
 * digest for user approval.
 */
export async function prepareChainAction(
  userId: string,
  intentId: string,
  context: PrepareChainActionContext,
): Promise<PreparationResult> {
  return prepareChainActionWithApprovalState(userId, intentId, context, false);
}

async function prepareChainActionWithApprovalState(
  userId: string,
  intentId: string,
  context: PrepareChainActionContext,
  refresh: boolean,
): Promise<PreparationResult> {
  return db.transaction(async (tx) => {
    await advisoryLock(tx, `chain-user:${userId}`);
    await advisoryLock(tx, `chain-intent:${intentId}`);
    const intent = (
      await tx
        .select()
        .from(schema.chainActionIntent)
        .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
        .for("update")
        .limit(1)
    )[0];
    if (!intent) throw new Error("Chain action intent does not exist");
    if (intent.executionMode === "delegated_session") {
      throw new DomainError("chain_session_unavailable", "Prepare a new action to sign with your wallet.", 409);
    }
    if (
      !["draft", "simulation_failed", "policy_denied", "awaiting_approval", "expired"].includes(intent.status) &&
      !(refresh && (intent.status === "approved" || intent.status === "awaiting_wallet_signature"))
    ) {
      throw new Error(`Chain action cannot be prepared from ${intent.status}`);
    }
    if (context.network.id !== intent.chainId) throw new ChainApprovalMismatchError("Preparation network does not match the chain action");
    const executionAddress = getAddress(context.executionAccountAddress);
    if (intent.executionAccountId) {
      const [account] = await tx
        .select({ address: schema.chainExecutionAccount.address })
        .from(schema.chainExecutionAccount)
        .where(and(
          eq(schema.chainExecutionAccount.id, intent.executionAccountId),
          eq(schema.chainExecutionAccount.userId, userId),
          eq(schema.chainExecutionAccount.chainId, intent.chainId),
          eq(schema.chainExecutionAccount.mode, "external_wallet"),
          eq(schema.chainExecutionAccount.status, "active"),
        ))
        .limit(1);
      if (!account || getAddress(account.address) !== executionAddress) {
        throw new ChainApprovalMismatchError("Preparation wallet does not match the bound execution account");
      }
    }

    if (intent.status === "awaiting_approval" || intent.status === "approved" || intent.status === "awaiting_wallet_signature") {
      await tx
        .update(schema.chainActionApproval)
        .set({ status: "invalidated", decidedAt: new Date() })
        .where(and(
          eq(schema.chainActionApproval.chainActionIntentId, intentId),
          eq(schema.chainActionApproval.userId, userId),
          inArray(schema.chainActionApproval.status, ["pending", "approved"]),
        ));
      await releaseSpendReservations(intentId, new Date(), tx);
    }

    const normalizedPayload = intent.normalizedPayload as { plan?: unknown; eligibility?: unknown };
    const plan = planFromStorage(normalizedPayload.plan);
    if (plan.chainId !== intent.chainId) throw new ChainApprovalMismatchError("Execution plan network does not match the chain action");
    if ((plan.type === "transaction" || plan.type === "batch_transaction") && getAddress(plan.from) !== executionAddress) {
      throw new ChainApprovalMismatchError("Execution plan signer does not match the preparation wallet");
    }
    const persistedEligibility =
      normalizedPayload.eligibility === "stock_token_acquisition" || normalizedPayload.eligibility === "perpetuals"
        ? normalizedPayload.eligibility
        : undefined;
    const normalizedHash = planInputHash({
      plan,
      kind: intent.kind,
      schemaVersion: intent.schemaVersion,
      ...(persistedEligibility ? { eligibility: persistedEligibility } : {}),
    });
    if (normalizedHash !== intent.normalizedHash) {
      throw new ChainApprovalMismatchError("Chain action normalized payload changed");
    }

    // Facts: derived from the immutable proposal snapshot at creation; the
    // execution account here is the one that will sign.
    const storedFacts = (intent.assetFlows ?? null) as ActionFacts | null;
    const facts: ActionFacts = storedFacts
      ? { ...storedFacts, executionAccount: executionAddress }
      : deriveActionFacts({
          chainId: intent.chainId,
          actionClass: intent.actionClass as ChainPolicyClass,
          kind: intent.kind,
          ...(intent.protocol ? { protocol: intent.protocol } : {}),
          ...(intent.target ? { target: intent.target } : {}),
          executionAccount: executionAddress,
          plan,
          payload: (intent.quotePayload ?? {}) as Record<string, unknown>,
          ...(context.slippageBps !== undefined ? { slippageBps: context.slippageBps } : {}),
          ...(context.recipient ? { recipient: context.recipient } : {}),
          ...(intent.quoteProvider
            ? {
                quote: {
                  provider: intent.quoteProvider,
                  ...(intent.quoteId ? { quoteId: intent.quoteId } : {}),
                  ...(intent.quoteExpiresAt ? { expiresAt: intent.quoteExpiresAt.toISOString() } : {}),
                },
              }
            : {}),
          additional: {
            ...(context.inputToken ? { inputToken: context.inputToken } : {}),
            ...(context.inputMaximum ? { inputMaximum: context.inputMaximum } : {}),
            ...(context.outputToken ? { outputToken: context.outputToken } : {}),
            ...(context.outputMinimum ? { outputMinimum: context.outputMinimum } : {}),
            ...(context.spender ? { spender: context.spender } : {}),
            ...(context.allowanceChange ? { allowanceChange: context.allowanceChange } : {}),
            ...(context.bridgeDestinationChainId ? { bridgeDestinationChainId: context.bridgeDestinationChainId } : {}),
          },
        });

    const policy = await currentChainPolicy(userId, tx);
    const policyVersion = policy.enforcedVersion;
    const policyHashValue = policyHash(policy);

    // Execution-equivalent simulation (§13 step 12).
    let simulation: SimulationEvidence;
    try {
      simulation = await simulateExecutionPlan(
        context.network,
        plan,
        getAddress(context.executionAccountAddress),
        intent.kind === "instant_token_launch"
          ? { transactionAbi: ARCHER_LIQUIDITY_LAUNCHER_ABI }
          : {},
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await tx
        .update(schema.chainActionIntent)
        .set({
          status: "simulation_failed",
          errorCode: "simulation_failed",
          errorMessage: message.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(schema.chainActionIntent.id, intentId));
      await tx.insert(schema.auditEvent).values({
        userId,
        actorType: "system",
        eventType: "chain.intent.simulation_failed",
        entityType: "chain_action_intent",
        entityId: intentId,
        metadataRedacted: { message: message.slice(0, 300) },
      });
      return { intent: { ...intent, status: "simulation_failed" }, status: "simulation_failed" };
    }
    if (!simulation.success) {
      await tx
        .update(schema.chainActionIntent)
        .set({
          status: "simulation_failed",
          errorCode: "simulation_reverted",
          errorMessage: simulation.revertReason?.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(schema.chainActionIntent.id, intentId));
      await tx.insert(schema.auditEvent).values({
        userId,
        actorType: "system",
        eventType: "chain.intent.simulation_reverted",
        entityType: "chain_action_intent",
        entityId: intentId,
        metadataRedacted: { message: (simulation.revertReason ?? "").slice(0, 300) },
      });
      return { intent: { ...intent, status: "simulation_failed" }, status: "simulation_failed" };
    }
    const simulationHash = planInputHash(simulation);

    // Restricted-asset classification is an intrinsic property of the facts:
    // classify the output asset from the immutable proposal/plan, never from
    // a model annotation. Bridge destinations and LP/lending assets count too.
    const restrictedCapabilities = new Set<ChainRestrictedCapability>(facts.restrictedCapabilities);
    if (intent.actionClass === "perpetuals") restrictedCapabilities.add("perpetuals");
    if (facts.outputToken) {
      const outputToken = facts.outputToken;
      try {
        const stockToken = await getStockTokenByAddress(context.network, getAddress(outputToken)).catch(() => null);
        if (stockToken) restrictedCapabilities.add("stock_token_acquisition");
      } catch {
        // malformed address in facts: reject below
      }
    }
    const requiredEligibility: ChainRestrictedCapability | undefined =
      restrictedCapabilities.size > 0 ? [...restrictedCapabilities][0] : undefined;
    if (requiredEligibility) {
      try {
        await requireEligibility(userId, requiredEligibility);
      } catch (error) {
        await tx
          .update(schema.chainActionIntent)
          .set({ status: "eligibility_denied", errorCode: "eligibility_required", updatedAt: new Date() })
          .where(eq(schema.chainActionIntent.id, intentId));
        throw error;
      }
    }

    // Risk classification (§16.8).
    const riskClass = classifyActionRisk(facts, {
      targetVerified: false,
      ...(context.estimatedUsd ? { estimatedUsd: context.estimatedUsd } : {}),
      ...(policy.highValueFinalityThreshold ? { highValueThresholdUsd: policy.highValueFinalityThreshold } : {}),
    });

    // Policy evaluation from server-derived facts (§16). The estimated gas
    // cost (gas units × current fee cap) feeds the maximumGas control.
    // `estimateTransactionGas` already fetched fee data during simulation; the
    // evidence carries it, so no second estimateFeesPerGas round trip is
    // needed for fresh simulations (older evidence falls back to a fetch).
    let gasEstimateWei: bigint | undefined;
    if (simulation.gasEstimate) {
      const maxFeePerGas = simulation.feeData?.maxFeePerGas
        ? BigInt(simulation.feeData.maxFeePerGas)
        : (
            await getChainClients(context.network)
              .public.estimateFeesPerGas()
              .catch(() => null)
          )?.maxFeePerGas;
      if (maxFeePerGas !== undefined) {
        gasEstimateWei = BigInt(simulation.gasLimit ?? simulation.gasEstimate) * maxFeePerGas;
      }
    }
    const denial = evaluateChainPolicy(policy, {
      chainId: intent.chainId,
      actionClass: intent.actionClass as ChainPolicyClass,
      ...(facts.protocol ? { protocol: facts.protocol } : {}),
      ...(facts.target ? { target: facts.target } : {}),
      ...(facts.recipients[0] ? { recipient: facts.recipients[0] } : {}),
      ...(facts.spenders[0] ? { spender: facts.spenders[0] } : {}),
      ...(facts.inputToken ? { token: facts.inputToken } : {}),
      ...(facts.nativeFlows[0] ? { nativeValueWei: BigInt(facts.nativeFlows[0].valueWei) } : {}),
      ...(facts.inputMaximum ? { tokenAmount: facts.inputMaximum } : {}),
      ...(facts.slippageBps !== undefined ? { slippageBps: facts.slippageBps } : {}),
      ...(facts.allowanceChanges[0] ? { allowance: facts.allowanceChanges[0].amount } : {}),
      ...(facts.bridgeDestinationChainId ? { destinationChainId: facts.bridgeDestinationChainId } : {}),
      ...(gasEstimateWei !== undefined ? { gasEstimateWei } : {}),
      autonomous: intent.source === "automation",
      riskClass,
    });
    if (denial) {
      await recordPolicyDenial(userId, intentId, denial, policyVersion, tx);
      await tx
        .update(schema.chainActionIntent)
        .set({
          status: "policy_denied",
          policyId: userId,
          policyVersion,
          policySnapshot: policySnapshot(policy),
          policyHash: policyHashValue,
          updatedAt: new Date(),
        })
        .where(eq(schema.chainActionIntent.id, intentId));
      return { intent: { ...intent, status: "policy_denied" }, status: "policy_denied", denial };
    }

    const now = new Date();
    const providerExpiry = plan.type === "provider_authorization" && plan.expiresAt ? Date.parse(plan.expiresAt) : Infinity;
    const effectiveExpiresAt = new Date(Math.min(
      now.getTime() + CHAIN_ACTION_APPROVAL_TTL_SECONDS * 1000,
      intent.quoteExpiresAt?.getTime() ?? Infinity,
      providerExpiry,
    ));
    if (effectiveExpiresAt <= now) {
      const [expired] = await tx
        .update(schema.chainActionIntent)
        .set({
          status: "expired",
          approvalExpiresAt: effectiveExpiresAt,
          errorCode: "quote_expired",
          errorMessage: "The provider terms expired during preparation.",
          updatedAt: now,
        })
        .where(eq(schema.chainActionIntent.id, intentId))
        .returning();
      if (!expired) throw new ChainApprovalMismatchError("Chain action preparation lost a concurrent transition");
      return { intent: expired, status: expired.status };
    }

    // Atomic spend reservation (§16.7): reserve inside this transaction so
    // concurrent actions cannot double-spend the same remaining limit.
    await reserveSpendForFacts(tx, userId, intentId, facts, policy);

    // Approval digest (§14): one canonical digest everywhere.
    const protocolDeployment = protocolDeploymentIdentity(simulation);
    const material: ChainApprovalMaterial = {
      chainId: intent.chainId,
      executionAccount: getAddress(context.executionAccountAddress),
      actionKind: intent.kind,
      schemaVersion: intent.schemaVersion,
      planHash: planHash(plan),
      ...(facts.protocol ? { protocol: facts.protocol } : {}),
      ...(facts.target ? { target: facts.target } : {}),
      calldataHashes: planCalls(intent).map((call) => planInputHash(call)),
      nativeValues: planCalls(intent).map((call) => call.value.toString()),
      ...(facts.inputToken ? { inputToken: facts.inputToken } : {}),
      ...(facts.inputMaximum ? { inputMaximum: facts.inputMaximum } : {}),
      ...(facts.outputToken ? { outputToken: facts.outputToken } : {}),
      ...(facts.outputMinimum ? { outputMinimum: facts.outputMinimum } : {}),
      ...(facts.slippageBps !== undefined ? { slippageBps: facts.slippageBps } : {}),
      ...(facts.recipients[0] ? { recipient: facts.recipients[0] } : {}),
      ...(facts.spenders[0] ? { spender: facts.spenders[0] } : {}),
      ...(facts.allowanceChanges[0] ? { allowanceChange: facts.allowanceChanges[0].amount } : {}),
      ...(facts.bridgeDestinationChainId ? { bridgeDestinationChainId: facts.bridgeDestinationChainId } : {}),
      ...(intent.quoteProvider ? { routeProvider: intent.quoteProvider } : {}),
      ...(intent.quoteId ? { quoteId: intent.quoteId } : {}),
      ...(intent.quoteExpiresAt ? { quoteExpiresAt: intent.quoteExpiresAt.toISOString() } : {}),
      ...(simulation.blockNumber !== undefined ? { simulationBlock: simulation.blockNumber } : {}),
      simulationHash,
      ...(intent.planHash ? { protocolDeploymentVersion: intent.planHash } : {}),
      ...(protocolDeployment ? { protocolDeployment } : {}),
      policyVersion,
      executionMode: "external_wallet",
      effectiveExpiresAt: effectiveExpiresAt.toISOString(),
    };

    const digest = chainApprovalDigest(material);
    const status = "awaiting_approval";
    if (intent.source === "automation") {
      await assertCurrentAutomationRun(tx, userId, intent.automationRunId, "triggered");
    }

    const [updated] = await tx
      .update(schema.chainActionIntent)
      .set({
        status,
        policyId: userId,
        policyVersion,
        policySnapshot: policySnapshot(policy),
        policyHash: policyHashValue,
        simulationBlock: simulation.blockNumber ? BigInt(simulation.blockNumber) : null,
        simulationPayload: simulation,
        simulationEvidence: simulation,
        simulationHash,
        approvalDigest: digest,
        approvalExpiresAt: effectiveExpiresAt,
        assetFlows: facts,
        riskClass,
        executionMode: "external_wallet",
        updatedAt: now,
      })
      .where(eq(schema.chainActionIntent.id, intentId))
      .returning();
    if (!updated) throw new Error("Unable to persist chain action preparation");

    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "system",
      eventType: "chain.intent.awaiting_approval",
      entityType: "chain_action_intent",
      entityId: intentId,
      metadataRedacted: { digest, expiresAt: effectiveExpiresAt.toISOString(), policyVersion, riskClass },
    });
    await writeNotification(tx, userId, "chain_approval");
    return { intent: updated, status, digest };
  });
}

async function reserveSpendForFacts(
  tx: Tx,
  userId: string,
  intentId: string,
  facts: ActionFacts,
  policy: typeof schema.chainPolicy.$inferSelect,
): Promise<void> {
  // Against the reservation ledger in this transaction, two concurrent
  // actions cannot both pass the same remaining daily limit check.
  const dayKey = todayKey();
  if (facts.inputMaximum && facts.inputToken) {
    const newAmount = BigInt(facts.inputMaximum);
    const ceiling = policy.maximumTokenAmounts?.[facts.inputToken.toLowerCase()];
    if (ceiling !== undefined) {
      const reserved = await reservedSpendForPeriod(userId, "daily", dayKey, tx);
      if (newAmount + (reserved.tokens[facts.inputToken.toLowerCase()] ?? 0n) > BigInt(ceiling)) {
        throw new Error("This action exceeds the remaining daily per-token spend limit.");
      }
    }
    await reserveSpend(tx, userId, intentId, {
      kind: "token",
      token: facts.inputToken,
      amountWei: facts.inputMaximum,
      period: "daily",
      periodKey: dayKey,
    });
  }
  const nativeFlow = facts.nativeFlows.find((flow) => BigInt(flow.valueWei) > 0n);
  if (nativeFlow && !facts.inputToken) {
    const newNative = BigInt(nativeFlow.valueWei);
    if (policy.maximumNativePerDay) {
      const weiPerEth = 10n ** 18n;
      const remaining = new Decimal(policy.maximumNativePerDay).mul(weiPerEth.toString()).toFixed(0);
      // Pass the active transaction so the reservation ledger read observes
      // this transaction's own uncommitted rows (§84).
      const reserved = await reservedSpendForPeriod(userId, "daily", dayKey, tx);
      if (newNative + reserved.native > BigInt(remaining)) {
        throw new Error("This action exceeds the remaining daily native spend limit.");
      }
    }
    await reserveSpend(tx, userId, intentId, {
      kind: "native",
      amountWei: nativeFlow.valueWei,
      period: "daily",
      periodKey: dayKey,
    });
  }
}

function protocolDeploymentIdentity(simulation: SimulationEvidence): ChainApprovalMaterial["protocolDeployment"] {
  if (!simulation.targetCodehashes) return undefined;
  const bytecodeHash = Object.values(simulation.targetCodehashes)[0];
  if (!bytecodeHash) return undefined;
  return { bytecodeHash };
}

function planCalls(intent: ChainActionIntentRow): Array<{ to: string; value: bigint; data: string }> {
  const plan = planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
  if (plan.type === "transaction") return [{ to: plan.to, value: plan.value, data: plan.data }];
  if (plan.type === "batch_transaction") return plan.calls;
  if (plan.type === "user_operation")
    return plan.calls.map((call) => ({ to: call.to, value: call.value, data: call.data }));
  if (plan.type === "bridge")
    return [{ to: plan.sourceCall.to, value: plan.sourceCall.value, data: plan.sourceCall.data }];
  return [];
}

export async function approveChainAction(
  userId: string,
  intentId: string,
  input: { sessionId: string; ipHash: string },
): Promise<{ intent: ChainActionIntentRow; approval: typeof schema.chainActionApproval.$inferSelect }> {
  const outcome = await db.transaction(async (tx) => {
    await advisoryLock(tx, `chain-user:${userId}`);
    await advisoryLock(tx, `chain-intent:${intentId}`);
    const intent = (
      await tx
        .select()
        .from(schema.chainActionIntent)
        .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
        .limit(1)
    )[0];
    if (!intent || intent.status !== "awaiting_approval" || !intent.approvalDigest || !intent.approvalExpiresAt) {
      throw new Error("Chain action is not awaiting approval");
    }
    if (intent.executionMode === "delegated_session") {
      throw new DomainError("chain_session_unavailable", "Prepare a new action to sign with your wallet.", 409);
    }
    const now = new Date();
    const quoteExpired = intent.quoteExpiresAt !== null && intent.quoteExpiresAt <= now;
    if (intent.approvalExpiresAt <= now || quoteExpired) {
      const [expired] = await tx
        .update(schema.chainActionIntent)
        .set({
          status: "expired",
          ...(quoteExpired ? { errorCode: "quote_expired", errorMessage: "The provider quote expired before approval." } : {}),
          updatedAt: now,
        })
        .where(and(eq(schema.chainActionIntent.id, intent.id), eq(schema.chainActionIntent.status, "awaiting_approval")))
        .returning({ id: schema.chainActionIntent.id });
      if (expired) await releaseSpendReservations(intent.id, now, tx);
      return quoteExpired ? new ChainApprovalExpiredError("The provider quote expired before approval") : new ChainApprovalExpiredError();
    }
    const policy = await currentChainPolicy(userId, tx);
    if (policy.enforcedVersion !== intent.policyVersion) {
      throw new ChainApprovalMismatchError("Chain policy changed; a new preparation is required");
    }
    const [approval] = await tx
      .insert(schema.chainActionApproval)
      .values({
        chainActionIntentId: intent.id,
        userId,
        status: "approved",
        source: "user",
        boundDigest: intent.approvalDigest,
        simulationHash: intent.simulationHash ?? null,
        policyHash: intent.policyHash ?? null,
        decisionSessionId: input.sessionId,
        expiresAt: intent.approvalExpiresAt,
        decidedAt: now,
      })
      .returning();
    const [updated] = await tx
      .update(schema.chainActionIntent)
      .set({ status: "approved", updatedAt: now })
      .where(
        and(
          eq(schema.chainActionIntent.id, intent.id),
          eq(schema.chainActionIntent.status, "awaiting_approval"),
          eq(schema.chainActionIntent.approvalDigest, intent.approvalDigest),
        ),
      )
      .returning();
    if (!updated || !approval)
      throw new ChainApprovalMismatchError("Chain action approval lost a concurrent transition");
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "user",
      eventType: "chain.intent.approved",
      entityType: "chain_action_intent",
      entityId: intent.id,
      metadataRedacted: { approvalId: approval.id, sessionIdHash: input.sessionId, digest: intent.approvalDigest },
    });
    return { intent: updated, approval };
  });
  if (outcome instanceof ChainApprovalExpiredError) throw outcome;
  return outcome;
}

export async function rejectChainAction(userId: string, intentId: string): Promise<ChainActionIntentRow> {
  return db.transaction(async (tx) => {
    await advisoryLock(tx, `chain-intent:${intentId}`);
    const intent = (
      await tx
        .select()
        .from(schema.chainActionIntent)
        .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
        .limit(1)
    )[0];
    if (!intent || intent.status !== "awaiting_approval") throw new Error("Chain action is not awaiting approval");
    await tx.insert(schema.chainActionApproval).values({
      chainActionIntentId: intent.id,
      userId,
      status: "denied",
      source: "user",
      boundDigest: intent.approvalDigest ?? "",
      simulationHash: intent.simulationHash ?? null,
      policyHash: intent.policyHash ?? null,
      expiresAt: intent.approvalExpiresAt ?? new Date(Date.now() + 60_000),
      decidedAt: new Date(),
    });
    const [updated] = await tx
      .update(schema.chainActionIntent)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(and(eq(schema.chainActionIntent.id, intent.id), eq(schema.chainActionIntent.status, "awaiting_approval")))
      .returning();
    if (!updated) throw new Error("Chain action rejection lost a concurrent transition");
    await releaseSpendReservations(intent.id, new Date(), tx);
    if (intent.kind === "instant_token_launch") {
      const { transitionTokenLaunchInTransaction } = await import("./token-launch-state.js");
      const launch = (
        await tx
          .select({ id: schema.tokenLaunch.id, status: schema.tokenLaunch.status })
          .from(schema.tokenLaunch)
          .where(and(eq(schema.tokenLaunch.transactionPlanId, intent.id), eq(schema.tokenLaunch.userId, userId)))
          .limit(1)
      )[0];
      if (launch?.status === "awaiting_confirmation") {
        await transitionTokenLaunchInTransaction(tx, {
          id: launch.id,
          userId,
          from: ["awaiting_confirmation"],
          to: "rejected_by_user",
          reasonCode: "rejected_by_user",
        });
      }
    }
    return updated;
  });
}

/**
 * Refresh (§13): re-run preparation. When anything material changed the prior
 * approval is invalidated; the caller observes the new digest.
 */
export async function refreshChainAction(
  userId: string,
  intentId: string,
  context: PrepareChainActionContext,
): Promise<PreparationResult> {
  return prepareChainActionWithApprovalState(userId, intentId, context, true);
}

export async function expirePendingChainApprovals(userId?: string): Promise<number> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const expired = await tx
      .update(schema.chainActionIntent)
      .set({ status: "expired", updatedAt: now })
      .where(and(
        eq(schema.chainActionIntent.status, "awaiting_approval"),
        lte(schema.chainActionIntent.approvalExpiresAt, now),
        userId === undefined ? undefined : eq(schema.chainActionIntent.userId, userId),
      ))
      .returning({ id: schema.chainActionIntent.id });
    await releaseSpendReservationsForIntents(expired.map(({ id }) => id), now, tx);
    return expired.length;
  });
}

export async function listPendingChainApprovals(userId: string) {
  return db
    .select()
    .from(schema.chainActionIntent)
    .where(and(eq(schema.chainActionIntent.userId, userId), eq(schema.chainActionIntent.status, "awaiting_approval")))
    .orderBy(desc(schema.chainActionIntent.createdAt));
}

export async function getChainActionIntent(userId: string, intentId: string) {
  return db
    .select()
    .from(schema.chainActionIntent)
    .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
    .limit(1)
    .then((rows) => rows[0] ?? null);
}

/** Idempotency-key lookup used by quote-handle prepare replay (§36). */
export async function getChainActionIntentByIdempotencyKey(userId: string, clientIdempotencyKey: string) {
  return db
    .select()
    .from(schema.chainActionIntent)
    .where(
      and(
        eq(schema.chainActionIntent.userId, userId),
        eq(schema.chainActionIntent.clientIdempotencyKey, clientIdempotencyKey),
      ),
    )
    .limit(1)
    .then((rows) => rows[0] ?? null);
}

export async function listChainActionActivity(userId: string, limit = 100) {
  return db
    .select({
      id: schema.chainActionIntent.id,
      kind: schema.chainActionIntent.kind,
      actionClass: schema.chainActionIntent.actionClass,
      status: schema.chainActionIntent.status,
      txHash: schema.chainActionIntent.txHash,
      createdAt: schema.chainActionIntent.createdAt,
    })
    .from(schema.chainActionIntent)
    .where(eq(schema.chainActionIntent.userId, userId))
    .orderBy(desc(schema.chainActionIntent.createdAt))
    .limit(Math.min(Math.max(limit, 1), 250));
}
