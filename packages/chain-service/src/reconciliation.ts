/**
 * Chain action reconciliation (§41). Worker polling is authoritative — never
 * the initial HTTP result. Transaction finality is staged: receipt (soft
 * confirm), L1 batch posting and Ethereum finality (§12). The receipt's block
 * must be canonical and covered by the network's safe or finalized head.
 *
 * The worker remains scheduled until the required finality for the action's
 * risk class is reached. `soft_confirmed` is NOT equivalent to settlement;
 * `posted_to_l1` is not `finalized`. Receipt block hashes are persisted and
 * revalidated on later stages to protect against reorg assumptions.
 *
 * Provider-signed orders (UniswapX) reconcile
 * through a dedicated order lifecycle (chain_provider_orders); real fill
 * transaction hashes reported by the provider then enter the normal finality
 * pipeline. UserOperations hand their resulting transaction to the same
 * pipeline rather than terminating at soft confirmation.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { getChainClients, planFromStorage, readTransactionStatus } from "@robinhood-agent/chain";
import type { ExecutionPlan, TransactionFinalityStage } from "@robinhood-agent/chain";
import { createLogger } from "@robinhood-agent/logging";
import { getUniswapXOrderStatus, networkForChainId } from "@robinhood-agent/robinhood-chain";
import { chainActionReconciliationJobId, getQueue, jobNames, queueNames } from "@robinhood-agent/queue";
import { requiredFinalityForRisk, type ChainRiskClass } from "./risk.js";
import { recordExternalWalletSubmission } from "./execution.js";
import { reconcileUserOperation } from "./smart-accounts.js";
import { reconcileTokenLaunchByPlan, type TokenLaunchReconciliationOutcome } from "./token-launch-reconciliation.js";

const log = createLogger({ component: "chain-reconciliation" });

interface ChainReconciliationOutcome {
  resolved: boolean;
  stage: TransactionFinalityStage | "not_found";
}

const TERMINAL_STAGES = new Set(["finalized", "reverted", "failed", "cancelled", "expired"]);

const STAGE_RANK: Record<TransactionFinalityStage, number> = {
  pending: 0,
  soft_confirmed: 1,
  posted_to_l1: 2,
  finalized: 3,
  reverted: 4,
};

function stageRank(stage: TransactionFinalityStage): number {
  return STAGE_RANK[stage] ?? 0;
}

function tokenLaunchChainOutcome(
  { status, resolved }: TokenLaunchReconciliationOutcome,
): ChainReconciliationOutcome {
  if (status === "finalized") return { resolved: true, stage: "finalized" };
  if (status === "confirmed") return { resolved: false, stage: "soft_confirmed" };
  if (status === "reverted") return { resolved: true, stage: "reverted" };
  if (
    [
      "preparation_blocked",
      "simulation_failed",
      "rejected_by_user",
      "expired",
      "submission_failed",
      "dropped",
      "replaced",
      "receipt_mismatch",
      "cancelled",
    ].includes(status)
  ) {
    return { resolved: true, stage: "not_found" };
  }
  return { resolved, stage: "not_found" };
}

function planFromIntent(intent: typeof schema.chainActionIntent.$inferSelect): ExecutionPlan | null {
  try {
    return planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
  } catch {
    return null;
  }
}

/**
 * Reconcile one non-terminal chain action. Receipt presence alone is soft
 * confirmation; L1 posting/finality are tracked separately, and the worker
 * keeps polling until the risk class's required finality is reached.
 */
export async function reconcileChainAction(
  userId: string,
  intentId: string,
  attemptId: string,
): Promise<ChainReconciliationOutcome> {
  const [intent, attempt] = await Promise.all([
    db
      .select()
      .from(schema.chainActionIntent)
      .where(and(eq(schema.chainActionIntent.id, intentId), eq(schema.chainActionIntent.userId, userId)))
      .limit(1)
      .then((rows) => rows[0]),
    db
      .select()
      .from(schema.chainExecutionAttempt)
      .where(eq(schema.chainExecutionAttempt.chainActionIntentId, intentId))
      .orderBy(desc(schema.chainExecutionAttempt.attemptNumber))
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  if (!intent || !attempt) throw new Error("Chain reconciliation target does not exist");
  if (attempt.id !== attemptId) return { resolved: true, stage: "not_found" };
  if (intent.kind === "instant_token_launch") {
    const report = attempt.requestPayload;
    if ((attempt.result === "pending" || attempt.result === "ambiguous") &&
        intent.executionMode === "external_wallet" && report && typeof report === "object" &&
        "txHash" in report && typeof report.txHash === "string" && !TERMINAL_STAGES.has(intent.status)) {
      const network = networkForChainId(intent.chainId);
      if (!network) return { resolved: false, stage: "not_found" };
      const submitted = await recordExternalWalletSubmission(userId, intentId, network, report.txHash as `0x${string}`);
      if (submitted.status === "reconciliation_required") return { resolved: false, stage: "not_found" };
    }
    // A raw transaction receipt cannot publish a launch action's success.
    // That requires the verified launch transition and registry transaction.
    const launch = await reconcileTokenLaunchByPlan(intentId);
    if (!launch) throw new Error("Token launch reconciliation target does not exist");
    return tokenLaunchChainOutcome(launch);
  }
  if (TERMINAL_STAGES.has(intent.status)) {
    return { resolved: true, stage: intent.status === "finalized" || intent.status === "reverted" ? intent.status : "not_found" };
  }

  const network = networkForChainId(intent.chainId);
  if (!network) return { resolved: false, stage: "not_found" };
  const plan = planFromIntent(intent);
  const riskClass = (intent.riskClass as ChainRiskClass | null) ?? "medium";
  const required = requiredFinalityForRisk(riskClass);

  // Provider-signed order path: dedicated lifecycle, then real fill tx hashes
  // enter the normal finality pipeline.
  if (intent.externalOrderId && (plan?.type === "typed_data" || plan?.type === "provider_authorization")) {
    const provider =
      plan.type === "typed_data" ? plan.relay?.provider ?? "unknown" : plan.provider;
    const outcome = await reconcileProviderOrder(intent, attempt, provider, intent.externalOrderId);
    if (outcome.kind === "settled") {
      // Filled orders still require an independently verifiable transaction.
      const fillHash = outcome.fillTxHashes[0];
      if (fillHash) return reconcileTransactionPath(intent, attempt, fillHash);
      return { resolved: false, stage: "not_found" };
    }
    if (outcome.kind === "terminal") {
      const [updated] = await db
        .update(schema.chainActionIntent)
        .set({ status: outcome.status, updatedAt: new Date() })
        .where(and(
          eq(schema.chainActionIntent.id, intent.id),
          eq(schema.chainActionIntent.userId, userId),
          eq(schema.chainActionIntent.status, intent.status),
          eq(schema.chainActionIntent.externalOrderId, intent.externalOrderId),
        ))
        .returning({ id: schema.chainActionIntent.id });
      return { resolved: Boolean(updated), stage: "not_found" };
    }
    // No terminal provider evidence yet.
    return { resolved: false, stage: "not_found" };
  }

  // UserOperation path: reconcile through the bundler userOpHash first; once
  // confirmed, hand the resulting transaction to the SAME finality pipeline.
  // This applies to ANY plan executed through a bundler (delegated-session
  // execution submits transaction/batch/bridge plans as user operations too).
  if (intent.userOpHash) {
    const op = await reconcileUserOperation(network, intent.userOpHash);
    if (op.state === "confirmed" && op.transactionHash) {
      return reconcileTransactionPath(intent, attempt, op.transactionHash);
    }
    if (op.state === "reverted" && op.transactionHash) {
      const persisted = await persistReconciled(intent, attempt, { txHash: op.transactionHash, stage: "reverted" });
      return { resolved: persisted, stage: persisted ? "reverted" : "not_found" };
    }
    return { resolved: false, stage: "not_found" };
  }

  const report = attempt.requestPayload;
  if (
    intent.executionMode === "external_wallet" &&
    report && typeof report === "object" && "txHash" in report && typeof report.txHash === "string" &&
    (attempt.result === "pending" || attempt.result === "ambiguous")
  ) {
    // Receipt presence is not approval evidence. Retry the original
    // read-only validation before accepting a wallet-reported hash.
    await recordExternalWalletSubmission(userId, intentId, network, report.txHash as `0x${string}`);
    return { resolved: false, stage: "not_found" };
  }
  if (!intent.txHash) return { resolved: false, stage: "not_found" };
  return reconcileTransactionPath(intent, attempt, intent.txHash as `0x${string}`, required);
}

async function reconcileTransactionPath(
  intent: typeof schema.chainActionIntent.$inferSelect,
  attempt: typeof schema.chainExecutionAttempt.$inferSelect,
  txHash: `0x${string}`,
  requiredOverride?: TransactionFinalityStage,
): Promise<ChainReconciliationOutcome> {
  const network = networkForChainId(intent.chainId);
  if (!network) return { resolved: false, stage: "not_found" };
  const riskClass = (intent.riskClass as ChainRiskClass | null) ?? "medium";
  const required = requiredOverride ?? requiredFinalityForRisk(riskClass);

  const status = await readTransactionStatus(network, txHash);
  if (!status?.receipt) {
    return { resolved: false, stage: "not_found" };
  }
  if (status.stage === "reverted") {
    if (intent.actionClass === "bridge") {
      const block = await getChainClients(network).public.getBlock({ blockNumber: status.receipt.blockNumber });
      if (block.hash?.toLowerCase() !== status.receipt.blockHash.toLowerCase()) {
        return { resolved: false, stage: "not_found" };
      }
    }
    const persisted = await persistReconciled(intent, attempt, {
      txHash, stage: "reverted", blockNumber: status.receipt.blockNumber, blockHash: status.receipt.blockHash, receipt: status.receipt,
    });
    if (!persisted) return { resolved: false, stage: "not_found" };
    return { resolved: true, stage: "reverted" };
  }
  const client = getChainClients(network).public;
  const { blockNumber, blockHash } = status.receipt;
  let stage: TransactionFinalityStage = "soft_confirmed";
  if (required !== "soft_confirmed") {
    const [canonical, safe, finalized] = await Promise.all([
      client.getBlock({ blockNumber }).catch(() => null),
      client.getBlock({ blockTag: "safe" }).catch(() => null),
      client.getBlock({ blockTag: "finalized" }).catch(() => null),
    ]);
    if (!canonical || canonical.hash !== blockHash) return { resolved: false, stage: "not_found" };
    if (finalized?.number != null && finalized.number >= blockNumber) stage = "finalized";
    else if (safe?.number != null && safe.number >= blockNumber) stage = "posted_to_l1";
  }
  const persisted = await persistReconciled(intent, attempt, {
    txHash,
    stage,
    blockNumber,
    blockHash,
    receipt: status.receipt,
  });
  if (!persisted) return { resolved: false, stage: "not_found" };
  return { resolved: stageRank(stage) >= stageRank(required), stage };
}

/** Provider order status → application lifecycle; captures real fill hashes. */
type ProviderOrderOutcome =
  | { kind: "open" }
  | { kind: "settled"; fillTxHashes: `0x${string}`[] }
  | { kind: "terminal"; status: "cancelled" | "expired" | "failed" };

async function reconcileProviderOrder(
  intent: typeof schema.chainActionIntent.$inferSelect,
  attempt: typeof schema.chainExecutionAttempt.$inferSelect,
  provider: string,
  externalOrderId: string,
): Promise<ProviderOrderOutcome> {
  const order = (
    await db
      .select()
      .from(schema.chainProviderOrder)
      .where(
        and(
          eq(schema.chainProviderOrder.chainActionIntentId, intent.id),
          eq(schema.chainProviderOrder.provider, provider),
          eq(schema.chainProviderOrder.externalOrderId, externalOrderId),
        ),
      )
      .limit(1)
  )[0];
  const observed = provider === "uniswapx" ? await getUniswapXOrderStatus(externalOrderId, intent.chainId) : null;
  if (!observed || observed.status === "unknown") return { kind: "open" };
  const { status, fillTxHashes } = observed;
  const orderStatus =
    status === "filled" ? "filled" : status === "cancelled" ? "cancelled" : status === "expired" ? "expired" : "open";

  if (order) {
    if (order.status === "filled" && status !== "filled") {
      return { kind: "settled", fillTxHashes: order.fillTxHashes as `0x${string}`[] };
    }
    const [updated] = await db
      .update(schema.chainProviderOrder)
      .set({ status: orderStatus, ...(fillTxHashes.length ? { fillTxHashes } : {}), updatedAt: new Date() })
      .where(and(eq(schema.chainProviderOrder.id, order.id), eq(schema.chainProviderOrder.status, order.status)))
      .returning({ id: schema.chainProviderOrder.id });
    if (!updated) return { kind: "open" };
  } else {
    await db.insert(schema.chainProviderOrder).values({
      userId: intent.userId,
      chainActionIntentId: intent.id,
      executionAttemptId: attempt.id,
      provider,
      externalOrderId,
      ...(intent.quoteId ? { quoteId: intent.quoteId } : {}),
      ...(attempt.signatureHash ? { signatureHash: attempt.signatureHash } : {}),
      status: orderStatus,
      submissionState: attempt.result,
      fillTxHashes,
    }).onConflictDoNothing();
  }

  if (status === "filled") {
    return { kind: "settled", fillTxHashes: fillTxHashes.length ? fillTxHashes : (order?.fillTxHashes ?? []) as `0x${string}`[] };
  }
  if (status === "cancelled" || status === "expired") {
    return { kind: "terminal", status };
  }
  return { kind: "open" };
}

async function persistReconciled(
  intent: typeof schema.chainActionIntent.$inferSelect,
  attempt: typeof schema.chainExecutionAttempt.$inferSelect,
  input: {
    txHash: string;
    stage: Exclude<TransactionFinalityStage, "pending">;
    blockNumber?: bigint;
    blockHash?: string;
    receipt?: unknown;
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chain-intent:${intent.id}`}, 0))`);
    const [current] = await tx.select().from(schema.chainActionIntent)
      .where(and(eq(schema.chainActionIntent.id, intent.id), eq(schema.chainActionIntent.userId, intent.userId)))
      .for("update")
      .limit(1);
    if (!current || current.txHash !== intent.txHash || current.status !== intent.status ||
        current.updatedAt.getTime() !== intent.updatedAt.getTime()) return false;
    const now = new Date();
    const existing = (
      await tx
        .select()
        .from(schema.chainTransaction)
        .where(and(eq(schema.chainTransaction.chainId, intent.chainId), eq(schema.chainTransaction.hash, input.txHash)))
        .limit(1)
    )[0];
    const reorg = Boolean(input.blockHash && existing?.blockHash && input.blockHash !== existing.blockHash);
    if (reorg) log.warn({ intentId: intent.id, txHash: input.txHash }, "receipt block hash changed; possible reorg");
    const statusForIntent = input.stage;
    const sameBlock = existing?.blockHash === input.blockHash;
    if (sameBlock && current.status === statusForIntent) return true;
    if (sameBlock && current.status === "posted_to_l1" && input.stage === "soft_confirmed") return true;

    const successful = input.stage !== "reverted";
    const posted = input.stage === "posted_to_l1" || input.stage === "finalized";
    const receipt: unknown = input.receipt
      ? JSON.parse(JSON.stringify(input.receipt, (_, value: unknown) => typeof value === "bigint" ? value.toString() : value))
      : null;
    const evidence = {
      blockNumber: input.blockNumber ?? null,
      blockHash: input.blockHash ?? null,
      receipt,
      softConfirmedAt: successful ? (reorg ? null : existing?.softConfirmedAt) ?? now : null,
      postedToL1At: posted ? (reorg ? null : existing?.postedToL1At) ?? now : null,
      finalizedAt: input.stage === "finalized" ? existing?.finalizedAt ?? now : null,
    };
    if (existing) {
      await tx.update(schema.chainTransaction).set(evidence).where(eq(schema.chainTransaction.id, existing.id));
    } else {
      const [account] = current.executionAccountId
        ? await tx.select({ address: schema.chainExecutionAccount.address }).from(schema.chainExecutionAccount)
            .where(eq(schema.chainExecutionAccount.id, current.executionAccountId)).limit(1)
        : [];
      if (!account) throw new Error("Reconciliation requires the bound execution account");
      await tx.insert(schema.chainTransaction).values({
        chainId: intent.chainId,
        hash: input.txHash,
        from: account.address,
        calldataHash: intent.normalizedHash,
        ...evidence,
      }).onConflictDoNothing();
    }
    await tx
      .update(schema.chainActionIntent)
      .set({
        status: statusForIntent,
        txHash: current.txHash ?? input.txHash,
        softConfirmedAt: evidence.softConfirmedAt,
        postedToL1At: evidence.postedToL1At,
        finalizedAt: evidence.finalizedAt,
        updatedAt: now,
      })
      .where(eq(schema.chainActionIntent.id, intent.id));
    await tx.update(schema.chainBridgeIntent).set({
      sourceTxHash: input.txHash,
      status: input.stage === "reverted" ? "failed" : "source_pending",
      updatedAt: now,
    }).where(and(
      eq(schema.chainBridgeIntent.chainActionIntentId, intent.id),
      eq(schema.chainBridgeIntent.status, "in_flight"),
      sql`${schema.chainBridgeIntent.sourceTxHash} is null`,
    ));
    await tx
      .update(schema.chainExecutionAttempt)
      .set({
        result: input.stage === "reverted" ? "rejected" : "accepted",
        responsePayload: { ...(attempt.responsePayload as object | null), stage: input.stage },
      })
      .where(and(eq(schema.chainExecutionAttempt.id, attempt.id), eq(schema.chainExecutionAttempt.chainActionIntentId, intent.id)));
    await tx.insert(schema.auditEvent).values({
      userId: intent.userId,
      actorType: "worker",
      eventType: "chain.intent.reconciled",
      entityType: "chain_action_intent",
      entityId: intent.id,
      metadataRedacted: { attemptId: attempt.id, txHash: input.txHash, stage: input.stage },
    });
    return true;
  });
}

/**
 * Discover the latest attempts of unresolved actions. Re-arm finished jobs
 * without disturbing active, waiting or delayed work.
 */
export async function enqueueStartupChainReconciliation(): Promise<number> {
  const { rows } = await db.execute<{ userId: string; intentId: string; attemptId: string }>(sql`
    select i.user_id as "userId", i.id as "intentId", latest.id as "attemptId"
    from chain_action_intents i
    join lateral (
      select a.id from chain_execution_attempts a
      where a.chain_action_intent_id = i.id
      order by a.attempt_number desc
      limit 1
    ) latest on true
    where i.status in ('signing', 'submitting', 'submitted', 'soft_confirmed', 'posted_to_l1', 'unknown', 'reconciliation_required')
       or (i.status in ('finalized', 'reverted') and exists (
         select 1 from token_launches l
         where l.transaction_plan_id = i.id and l.status in ('submitted', 'confirmed', 'reorged')
       ))
  `);
  if (!rows.length) return 0;
  const queue = getQueue(queueNames.chainReconciliation);
  let enqueued = 0;
  for (const row of rows) {
    const jobId = chainActionReconciliationJobId(row.attemptId);
    const job = await queue.getJob(jobId);
    if (!job) {
      await queue.add(jobNames.reconcileChainAction, row, {
        jobId, attempts: 12, backoff: { type: "exponential", delay: 5_000 },
      });
      enqueued += 1;
      continue;
    }
    const state = await job.getState();
    if (state !== "failed" && state !== "completed") continue;
    try {
      await job.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
      enqueued += 1;
    } catch (error) {
      if (await job.getState() === state) throw error;
    }
  }
  return enqueued;
}
