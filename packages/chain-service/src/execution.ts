/**
 * Chain action execution (§12, §41). Exactly one mutation coordinator per
 * execution account/mode serializes nonce usage; submissions are idempotent
 * and reconciled independently of the initial HTTP result. An ambiguous
 * submission is never blindly retried — it transitions to
 * reconciliation_required and must be reconciled by hash/order id first.
 *
 * Attempts form a real state machine: a pending/ambiguous attempt blocks
 * further attempts; a definitively rejected attempt may start a NEW attempt
 * (after re-quote/re-simulation/re-approval as needed). Execution verifies
 * the canonical approval digest — `intent.approvalDigest` — not a simulation
 * hash.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getAddress, type Address, type Hex } from "viem";
import { db, schema } from "@robinhood-agent/db";
import {
  ChainApprovalExpiredError,
  ChainApprovalMismatchError,
  ChainSubmissionError,
  getChainClients,
  planFromStorage,
  recoverTypedDataSigner,
} from "@robinhood-agent/chain";
import type { ExecutionPlan } from "@robinhood-agent/chain";
import type { ChainNetwork } from "@robinhood-agent/chain";
import { createLogger } from "@robinhood-agent/logging";
import { getQueue, jobNames, queueNames, chainActionReconciliationJobId, chainBridgeReconciliationJobId } from "@robinhood-agent/queue";
import { commitSpendReservations, releaseSpendReservations } from "./reservations.js";
import { revalidateBeforeSigning } from "./revalidation.js";
import { networkForChainId, submitUniswapXOrder } from "@robinhood-agent/robinhood-chain";
import { createChainBridgeIntent } from "./bridge-reconciliation.js";
import { recordTokenLaunchWalletSubmissionMetric } from "./token-launch-telemetry.js";
import { transitionTokenLaunchInTransaction } from "./token-launch-state.js";
import { currentChainPolicy } from "./policy.js";

const log = createLogger({ component: "chain-execution" });

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
interface SubmissionIdentifiers {
  txHash?: Hex;
  userOpHash?: string;
  walletCallId?: string;
  externalOrderId?: string;
}

async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * Begin (or reuse) an execution attempt. Returns the latest attempt only when
 * it is still pending/ambiguous (never replay those); otherwise creates the
 * next numbered attempt. Verifies the canonical approval digest.
 */
async function beginChainExecutionAttempt(
  userId: string,
  intentId: string,
  input: {
    requestPayload: unknown;
    approvalDigest: string | null;
    idempotencyKey?: string;
    signatureHash?: string;
    quoteId?: string;
  },
) {
  return db.transaction(async (tx) => {
    await advisoryLock(tx, `chain-user:${userId}`);
    await advisoryLock(tx, `chain-intent:${intentId}`);
    const intent = (
      await tx
        .select()
        .from(schema.chainActionIntent)
        .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
        .limit(1)
    )[0];
    if (!intent || intent.executionMode !== "external_wallet" || intent.approvalDigest !== input.approvalDigest) {
      throw new ChainApprovalMismatchError("The approved execution scope changed");
    }
    const latest = (
      await tx
        .select()
        .from(schema.chainExecutionAttempt)
        .where(eq(schema.chainExecutionAttempt.chainActionIntentId, intentId))
        .orderBy(desc(schema.chainExecutionAttempt.attemptNumber))
        .limit(1)
    )[0];
    if (latest && (latest.result === "pending" || latest.result === "ambiguous" || latest.result === "accepted")) {
      // Never replay an unresolved or accepted attempt.
      return { intent, attempt: latest, created: false as const };
    }
    if (intent.status !== "approved" && intent.status !== "awaiting_wallet_signature") {
      throw new ChainApprovalMismatchError("Chain action is not approved for execution");
    }
    if (input.signatureHash) {
      const policy = await currentChainPolicy(userId, tx);
      if (policy.enforcedVersion !== intent.policyVersion) {
        throw new ChainApprovalMismatchError("Chain policy changed; a new preparation is required");
      }
    }
    const approval = (
      await tx
        .select()
        .from(schema.chainActionApproval)
        .where(
          and(
            eq(schema.chainActionApproval.chainActionIntentId, intentId),
            eq(schema.chainActionApproval.userId, userId),
            eq(schema.chainActionApproval.status, "approved"),
          ),
        )
        .orderBy(desc(schema.chainActionApproval.createdAt))
        .limit(1)
    )[0];
    if (!approval || approval.boundDigest !== intent.approvalDigest || approval.expiresAt <= new Date()) {
      throw new ChainApprovalExpiredError("Chain action approval is absent, mismatched, or expired");
    }
    const plan = planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
    const submissionType =
      plan.type === "typed_data"
        ? "typed_data"
        : plan.type === "user_operation"
          ? "user_operation"
          : plan.type === "bridge"
            ? "bridge"
            : plan.type === "batch_transaction"
              ? "batch_transaction"
              : plan.type === "provider_authorization"
                ? "provider_authorization"
                : "transaction";
    const attemptNumber = latest ? latest.attemptNumber + 1 : 1;
    const [attempt] = await tx
      .insert(schema.chainExecutionAttempt)
      .values({
        chainActionIntentId: intentId,
        approvalId: approval.id,
        attemptNumber,
        idempotencyKey: input.idempotencyKey ?? `${intentId}:${approval.id}:${attemptNumber}`,
        submissionType,
        requestPayload: input.requestPayload,
        ...(input.signatureHash ? { signatureHash: input.signatureHash } : {}),
        ...(input.quoteId ? { quoteId: input.quoteId } : {}),
        result: "pending",
      })
      .returning();
    if (!attempt) throw new Error("Unable to create chain execution attempt");
    const [updated] = await tx
      .update(schema.chainActionIntent)
      .set({ status: "signing", updatedAt: new Date() })
      .where(and(eq(schema.chainActionIntent.id, intent.id), eq(schema.chainActionIntent.status, intent.status)))
      .returning();
    if (!updated) throw new ChainApprovalMismatchError("Chain action execution lost a concurrent transition");
    return { intent: updated, attempt, created: true as const };
  });
}

async function enqueueReconciliation(userId: string, intentId: string, attemptId: string): Promise<void> {
  await getQueue(queueNames.chainReconciliation).add(
    jobNames.reconcileChainAction,
    { userId, intentId, attemptId },
    {
      jobId: chainActionReconciliationJobId(attemptId),
      attempts: 12,
      backoff: { type: "exponential", delay: 5_000 },
      delay: 5_000,
    },
  );
}

async function markChainSubmissionAccepted(
  userId: string,
  intentId: string,
  attemptId: string,
  identifiers: SubmissionIdentifiers,
  afterAcceptedInTransaction?: (tx: Tx) => Promise<void>,
): Promise<void> {
  const changed = await db.transaction(async (tx) => {
    await advisoryLock(tx, `chain-intent:${intentId}`);
    const [intent] = await tx
      .update(schema.chainActionIntent)
      .set({
        status: "submitted",
        txHash: identifiers.txHash ?? null,
        userOpHash: identifiers.userOpHash ?? null,
        walletCallId: identifiers.walletCallId ?? null,
        externalOrderId: identifiers.externalOrderId ?? null,
        submittedAt: new Date(),
        updatedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      })
      .where(and(
        eq(schema.chainActionIntent.id, intentId),
        eq(schema.chainActionIntent.userId, userId),
        inArray(schema.chainActionIntent.status, ["signing", "reconciliation_required"]),
      ))
      .returning();
    if (!intent) return null;
    const [attempt] = await tx
      .update(schema.chainExecutionAttempt)
      .set({ result: "accepted", responsePayload: identifiers, error: null })
      .where(and(
        eq(schema.chainExecutionAttempt.id, attemptId),
        eq(schema.chainExecutionAttempt.chainActionIntentId, intentId),
        inArray(schema.chainExecutionAttempt.result, ["pending", "ambiguous"]),
      ))
      .returning({ id: schema.chainExecutionAttempt.id });
    if (!attempt) throw new ChainApprovalMismatchError("Execution attempt lost a concurrent transition");
    await commitSpendReservations(intentId, tx);
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "agent",
      eventType: "chain.intent.submitted",
      entityType: "chain_action_intent",
      entityId: intentId,
      metadataRedacted: { attemptId, txHash: identifiers.txHash ?? null },
    });
    await afterAcceptedInTransaction?.(tx);
    const { plan: storedPlan } = intent.normalizedPayload as { plan?: unknown };
    const plan = planFromStorage(storedPlan);
    if (plan.type === "bridge") {
      const bridge = await createChainBridgeIntent({
        userId,
        chainActionIntentId: intentId,
        chainId: plan.chainId,
        destinationChainId: plan.destinationChainId,
        sourceToken: plan.sourceToken,
        destinationToken: plan.destinationToken,
        amount: plan.amount.toString(),
        provider: plan.provider,
        ...(intent.quoteId ? { providerQuoteId: intent.quoteId } : {}),
        ...(identifiers.txHash ? { sourceTxHash: identifiers.txHash } : {}),
      }, tx);
      return { bridgeIntentId: bridge.id };
    }
    return {};
  });
  if (!changed) return;
  await Promise.all([
    enqueueReconciliation(userId, intentId, attemptId),
    changed.bridgeIntentId
      ? getQueue(queueNames.chainReconciliation).add(jobNames.reconcileChainBridge, { bridgeIntentId: changed.bridgeIntentId }, {
          jobId: chainBridgeReconciliationJobId(changed.bridgeIntentId),
          attempts: 20,
          backoff: { type: "exponential", delay: 30_000 },
          removeOnComplete: { age: 86_400, count: 1_000 },
          removeOnFail: { age: 604_800, count: 2_000 },
        })
      : undefined,
  ]);
}

async function markChainSubmissionAmbiguous(
  userId: string,
  intentId: string,
  attemptId: string,
  errorMessage: string,
  identifiers?: { txHash?: Hex; userOpHash?: string; walletCallId?: string; externalOrderId?: string },
): Promise<void> {
  const changed = await db.transaction(async (tx) => {
    await advisoryLock(tx, `chain-intent:${intentId}`);
    const [intent] = await tx
      .update(schema.chainActionIntent)
      .set({
        status: "reconciliation_required",
        ...(identifiers?.txHash ? { txHash: identifiers.txHash } : {}),
        ...(identifiers?.userOpHash ? { userOpHash: identifiers.userOpHash } : {}),
        ...(identifiers?.walletCallId ? { walletCallId: identifiers.walletCallId } : {}),
        ...(identifiers?.externalOrderId ? { externalOrderId: identifiers.externalOrderId } : {}),
        errorCode: "ambiguous_submission",
        errorMessage: errorMessage.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(and(
        eq(schema.chainActionIntent.id, intentId),
        eq(schema.chainActionIntent.userId, userId),
        eq(schema.chainActionIntent.status, "signing"),
      ))
      .returning({ id: schema.chainActionIntent.id });
    if (!intent) return false;
    const [attempt] = await tx
      .update(schema.chainExecutionAttempt)
      .set({
        result: "ambiguous",
        ...(identifiers ? { responsePayload: identifiers } : {}),
        error: { code: "ambiguous_submission", message: errorMessage.slice(0, 500) },
      })
      .where(and(
        eq(schema.chainExecutionAttempt.id, attemptId),
        eq(schema.chainExecutionAttempt.chainActionIntentId, intentId),
        eq(schema.chainExecutionAttempt.result, "pending"),
      ))
      .returning({ id: schema.chainExecutionAttempt.id });
    if (!attempt) throw new ChainApprovalMismatchError("Execution attempt lost a concurrent transition");
    await tx.insert(schema.outboxEvent).values({
      topic: "chain.action.reconciliation.requested",
      aggregateType: "chain_action_intent",
      aggregateId: intentId,
      payload: { userId, intentId, attemptId },
    });
    return true;
  });
  if (changed) await enqueueReconciliation(userId, intentId, attemptId);
}

async function markExternalSubmissionRejected(
  userId: string,
  intentId: string,
  attemptId: string,
  errorMessage: string,
  tokenLaunchFailure?: {
    status: "submission_failed" | "receipt_mismatch";
    code: string;
    summary: string;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    await advisoryLock(tx, `chain-intent:${intentId}`);
    const [intent] = await tx
      .update(schema.chainActionIntent)
      .set({
        status: "failed",
        errorCode: "external_submission_rejected",
        errorMessage: errorMessage.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(and(
        eq(schema.chainActionIntent.id, intentId),
        eq(schema.chainActionIntent.userId, userId),
        inArray(schema.chainActionIntent.status, ["signing", "reconciliation_required"]),
      ))
      .returning({ id: schema.chainActionIntent.id });
    if (!intent) return;
    const [attempt] = await tx
      .update(schema.chainExecutionAttempt)
      .set({ result: "rejected", error: { code: "external_submission_rejected", message: errorMessage.slice(0, 500) } })
      .where(and(
        eq(schema.chainExecutionAttempt.id, attemptId),
        eq(schema.chainExecutionAttempt.chainActionIntentId, intentId),
        inArray(schema.chainExecutionAttempt.result, ["pending", "ambiguous"]),
      ))
      .returning({ id: schema.chainExecutionAttempt.id });
    if (!attempt) throw new ChainApprovalMismatchError("Execution attempt lost a concurrent transition");
    await releaseSpendReservations(intentId, new Date(), tx);
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "system",
      eventType: "chain.intent.submission_rejected",
      entityType: "chain_action_intent",
      entityId: intentId,
      metadataRedacted: { attemptId, code: "external_submission_rejected" },
    });
    if (tokenLaunchFailure) {
      const launch = (
        await tx
          .select({ id: schema.tokenLaunch.id, status: schema.tokenLaunch.status })
          .from(schema.tokenLaunch)
          .where(
            and(
              eq(schema.tokenLaunch.userId, userId),
              eq(schema.tokenLaunch.transactionPlanId, intentId),
            ),
          )
          .limit(1)
      )[0];
      if (launch?.status === "awaiting_confirmation") {
        await transitionTokenLaunchInTransaction(tx, {
          id: launch.id,
          userId,
          from: ["awaiting_confirmation"],
          to: tokenLaunchFailure.status,
          reasonCode: tokenLaunchFailure.code,
          patch: {
            errorCode: tokenLaunchFailure.code,
            errorSummary: tokenLaunchFailure.summary,
          },
        });
      }
    }
  });
}

/**
 * External-wallet submission (§38): the browser signs and broadcasts, then
 * reports the transaction hash. The server validates the onchain transaction
 * against the approved intent (from/to/data/value + chain), or moves a
 * not-yet-indexed hash to reconciliation instead of trusting or retrying it.
 */
export async function recordExternalWalletSubmission(
  userId: string,
  intentId: string,
  network: ChainNetwork,
  txHash: Hex,
): Promise<{ status: "submitted" | "reconciliation_required" }> {
  const intent = (
    await db
      .select()
      .from(schema.chainActionIntent)
      .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
      .limit(1)
  )[0];
  if (!intent || intent.executionMode !== "external_wallet") {
    throw new ChainApprovalMismatchError("Chain action is not awaiting external wallet execution");
  }
  if (network.id !== intent.chainId) {
    throw new ChainSubmissionError("Submission network does not match the approved intent", false);
  }
  const hash = txHash.toLowerCase() as Hex;
  if (
    intent.txHash?.toLowerCase() === hash &&
    ["submitted", "soft_confirmed", "posted_to_l1", "finalized", "reverted"].includes(intent.status)
  ) {
    return { status: "submitted" };
  }
  const started = await beginChainExecutionAttempt(userId, intentId, {
    approvalDigest: intent.approvalDigest,
    requestPayload: { kind: intent.kind, txHash: hash },
  });
  const attemptId = started.attempt.id;
  const report = started.attempt.requestPayload;
  if (!report || typeof report !== "object" || !("txHash" in report) ||
      typeof report.txHash !== "string" || report.txHash.toLowerCase() !== hash) {
    throw new ChainApprovalMismatchError("The execution attempt already has a different submission");
  }
  if (started.attempt.result === "accepted") return { status: "submitted" };
  const client = getChainClients(network).public;
  let transaction;
  try {
    transaction = await client.getTransaction({ hash });
  } catch {
    await markChainSubmissionAmbiguous(
      userId,
      intentId,
      attemptId,
      "The wallet returned a transaction hash, but the network has not indexed it yet.",
      { txHash: hash },
    );
    if (intent.kind === "instant_token_launch") {
      await recordTokenLaunchWalletSubmissionMetric("ambiguous").catch(() => undefined);
    }
    return { status: "reconciliation_required" };
  }
  let plan: ExecutionPlan;
  try {
    plan = planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
  } catch (error) {
    await markExternalSubmissionRejected(
      userId,
      intentId,
      attemptId,
      "The approved execution plan is invalid",
      intent.kind === "instant_token_launch"
        ? {
            status: "receipt_mismatch",
            code: "PLAN_MUTATED",
            summary: "The approved token-launch plan failed its immutable integrity check.",
          }
        : undefined,
    );
    throw error;
  }
  if (plan.type !== "transaction" && plan.type !== "bridge") {
    await markExternalSubmissionRejected(
      userId,
      intentId,
      attemptId,
      "External wallet execution supports transaction plans only",
      intent.kind === "instant_token_launch"
        ? {
            status: "receipt_mismatch",
            code: "CALLDATA_INVARIANT_FAILED",
            summary: "The token-launch plan no longer contains the required transaction shape.",
          }
        : undefined,
    );
    throw new ChainSubmissionError("External wallet execution supports transaction plans only", false);
  }
  let expectedFrom: Address;
  try {
    expectedFrom = await boundExecutionAccountAddress(userId, intent.executionAccountId, intent.chainId, false);
  } catch (error) {
    if (!(error instanceof ChainSubmissionError)) throw error;
    await markExternalSubmissionRejected(
      userId,
      intentId,
      attemptId,
      "The bound execution wallet is unavailable",
      intent.kind === "instant_token_launch"
        ? {
            status: "submission_failed",
            code: "WALLET_ACCOUNT_MISMATCH",
            summary: "The wallet bound to this token launch is no longer available.",
          }
        : undefined,
    );
    throw error;
  }
  const call = plan.type === "transaction" ? plan : plan.sourceCall;
  const matches =
    plan.chainId === network.id &&
    (transaction.chainId === undefined || transaction.chainId === network.id) &&
    transaction.hash.toLowerCase() === hash &&
    transaction.from.toLowerCase() === expectedFrom.toLowerCase() &&
    (plan.type !== "transaction" || plan.from.toLowerCase() === expectedFrom.toLowerCase()) &&
    transaction.to?.toLowerCase() === call.to.toLowerCase() &&
    transaction.input.toLowerCase() === call.data.toLowerCase() &&
    transaction.value === call.value;
  if (!matches) {
    await markExternalSubmissionRejected(
      userId,
      intentId,
      attemptId,
      "Reported transaction does not match the approved intent",
      intent.kind === "instant_token_launch"
        ? {
            status: "receipt_mismatch",
            code: "RECEIPT_MISMATCH",
            summary: "The wallet-reported transaction does not match the approved token-launch plan.",
          }
        : undefined,
    );
    if (intent.kind === "instant_token_launch") {
      await recordTokenLaunchWalletSubmissionMetric("rejected").catch(() => undefined);
    }
    throw new ChainSubmissionError("Reported transaction does not match the approved intent", false);
  }
  if (intent.kind === "instant_token_launch") {
    const { markTokenLaunchSubmittedInTransaction } = await import("./token-launch.js");
    await markChainSubmissionAccepted(userId, intentId, attemptId, { txHash: hash }, (tx) =>
      markTokenLaunchSubmittedInTransaction(tx, userId, intentId, hash, transaction.nonce),
    );
    await recordTokenLaunchWalletSubmissionMetric("submitted").catch(() => undefined);
  } else {
    await markChainSubmissionAccepted(userId, intentId, attemptId, { txHash: hash });
  }
  return { status: "submitted" };
}

// ---------------------------------------------------------------------------
// Typed-intent relay (§11, §41.4). UniswapX orders are EIP-712 intents, NOT
// EVM transactions: the browser signs the exact provider-returned typed data
// and the server relays it to the provider API, persisting the provider order
// id for provider-specific reconciliation.
//
// The durable execution attempt is created and locked BEFORE any external
// side effect: an ambiguous timeout becomes `submission_unknown`, reconciled
// by order/signature hash, and is never blindly retried.
// ---------------------------------------------------------------------------

interface TypedDataRelayInput {
  signature: Hex;
  provider: "uniswapx";
  quoteId?: string;
}

interface TypedDataRelayResult {
  intentId: string;
  provider: string;
  externalOrderId: string;
  relayed: true;
}

export async function recordTypedDataRelay(
  userId: string,
  intentId: string,
  input: TypedDataRelayInput,
): Promise<TypedDataRelayResult> {
  const intent = (
    await db
      .select()
      .from(schema.chainActionIntent)
      .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
      .limit(1)
  )[0];
  if (!intent || intent.executionMode !== "external_wallet") {
    throw new ChainApprovalMismatchError("Chain action is not awaiting external wallet signing");
  }
  const plan = planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
  if (plan.type !== "typed_data" || !plan.relay) {
    throw new ChainSubmissionError("Relay requires a typed-data intent with a relay payload", false);
  }
  if (plan.relay.provider !== input.provider) {
    throw new ChainSubmissionError(
      `Relay provider mismatch: intent is ${plan.relay.provider}, reported ${input.provider}`,
      false,
    );
  }
  if (input.quoteId && intent.quoteId && input.quoteId !== intent.quoteId) {
    throw new ChainSubmissionError("Relay quote id does not match the approved quote", false);
  }
  const signatureHash = hashOfSignature(input.signature);
  if (intent.externalOrderId) {
    const [attempt] = await db.select({ id: schema.chainExecutionAttempt.id })
      .from(schema.chainExecutionAttempt)
      .where(and(
        eq(schema.chainExecutionAttempt.chainActionIntentId, intentId),
        eq(schema.chainExecutionAttempt.signatureHash, signatureHash),
        eq(schema.chainExecutionAttempt.result, "accepted"),
      ))
      .limit(1);
    if (attempt) return { intentId, provider: input.provider, externalOrderId: intent.externalOrderId, relayed: true };
  }
  if (intent.status === "signing" || intent.status === "reconciliation_required") {
    throw new ChainSubmissionError("The relay already has an unresolved submission", true);
  }
  if (intent.status !== "approved" && intent.status !== "awaiting_wallet_signature") {
    throw new ChainApprovalMismatchError("Chain action is not awaiting wallet signing");
  }

  // JIT revalidation immediately before the relay side effect.
  const network = networkForChainId(intent.chainId);
  if (!network) throw new ChainApprovalMismatchError("Chain is not configured for relay");
  await revalidateBeforeSigning(userId, intentId, network);

  const expectedSigner = await boundExecutionAccountAddress(userId, intent.executionAccountId, intent.chainId);

  // Verify the exact signature: it must recover to the execution account over
  // the immutable stored typed-data payload — never a synthesized digest.
  const recovered = await recoverTypedDataSigner(
    plan.domain as never,
    plan.types as never,
    plan.primaryType,
    plan.message as never,
    input.signature,
  ).catch(() => null);
  if (!recovered || getAddress(recovered).toLowerCase() !== expectedSigner.toLowerCase()) {
    throw new ChainSubmissionError("Relay signature does not match the approved intent signer", false);
  }

  // Persist the attempt before writing to the provider. An ambiguous
  // submission must be reconciled, never re-sent.
  const started = await beginChainExecutionAttempt(userId, intentId, {
    approvalDigest: intent.approvalDigest,
    requestPayload: { kind: intent.kind, signatureHash, provider: input.provider },
    signatureHash,
    ...(intent.quoteId ? { quoteId: intent.quoteId } : {}),
    idempotencyKey: `${intentId}:${input.provider}:${signatureHash}`,
  });
  if (!started.created) {
    if (started.attempt.result === "accepted" && started.attempt.signatureHash === signatureHash && started.intent.externalOrderId) {
      return { intentId, provider: input.provider, externalOrderId: started.intent.externalOrderId, relayed: true };
    }
    throw new ChainSubmissionError("The relay already has an unresolved submission", true);
  }
  const attemptId = started.attempt.id;

  // Relay to the provider API. Ambiguity becomes reconciliation — never retry.
  let externalOrderId: string | undefined;
  try {
    const result = await submitUniswapXOrder(plan.relay.submissionPayload, input.signature);
    externalOrderId = result?.orderHash;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await markChainSubmissionAmbiguous(userId, intentId, attemptId, message);
    throw new ChainSubmissionError(`Relay submission ambiguous: ${message.slice(0, 300)}`, true);
  }
  if (!externalOrderId) {
    await markChainSubmissionAmbiguous(
      userId,
      intentId,
      attemptId,
      "Relay provider did not return an order id; the order may still have been accepted.",
    );
    throw new ChainSubmissionError("Relay provider did not return an order id; the order outcome is unknown", true);
  }

  await markChainSubmissionAccepted(userId, intentId, attemptId, {
    externalOrderId,
  });
  log.info({ intentId, provider: input.provider, externalOrderId }, "typed-data intent relayed");
  return { intentId, provider: input.provider, externalOrderId, relayed: true };
}

function hashOfSignature(signature: Hex): string {
  return createHash("sha256").update(signature.toLowerCase()).digest("hex");
}

async function boundExecutionAccountAddress(
  userId: string,
  executionAccountId: string | null,
  chainId: number,
  requireActive = true,
): Promise<Address> {
  if (!executionAccountId) {
    throw new ChainSubmissionError("Intent has no bound execution account address", false);
  }
  const account = (
    await db
      .select({ address: schema.chainExecutionAccount.address })
      .from(schema.chainExecutionAccount)
      .where(
        and(
          eq(schema.chainExecutionAccount.id, executionAccountId),
          eq(schema.chainExecutionAccount.userId, userId),
          eq(schema.chainExecutionAccount.chainId, chainId),
          requireActive ? eq(schema.chainExecutionAccount.status, "active") : undefined,
        ),
      )
      .limit(1)
  )[0];
  if (!account) {
    throw new ChainSubmissionError("The execution account bound to this intent is unavailable", false);
  }
  return getAddress(account.address);
}

export { getAddress, type Address };
