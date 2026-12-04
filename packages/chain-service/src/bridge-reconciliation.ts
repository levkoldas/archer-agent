/**
 * Bridge reconciliation (§24, §41). Bridges have an independent lifecycle
 * (source_pending → source_confirmed → in_flight → retryable_pending →
 * retryable_redeemable → destination_ready → claimable → claim_submitted →
 * completed / failed).
 *
 * Canonical L2→L1 withdrawals become claimable ONLY on REAL message status
 * (Arbitrum Nitro L2→L1 message CONFIRMED). "Message not found + N days
 * elapsed" NEVER implies claimable — not-found may mean RPC/provider failure.
 * The challenge window is a pure informational bound derived from the
 * IMMUTABLE source confirmation timestamp, never from `updatedAt`.
 *
 * Retryable tickets are only advanced on real Arbitrum retryable status, not
 * local state alone.
 */
import { JsonRpcProvider } from "@ethersproject/providers";
import { ChildTransactionReceipt, constants } from "@arbitrum/sdk";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import type { Transaction } from "@robinhood-agent/db";
import { getChainClients, type ChainNetwork } from "@robinhood-agent/chain";
import { networkForChainId, readL1ToL2MessageState, readL2ToL1MessageState } from "@robinhood-agent/robinhood-chain";
import { TransactionReceiptNotFoundError, type Hex } from "viem";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "chain-bridge-reconciliation" });

type BridgeReconciledResult = {
  intent: typeof schema.chainBridgeIntent.$inferSelect;
  status: (typeof schema.chainBridgeIntent.$inferSelect)["status"];
};

interface CreateBridgeIntentInput {
  userId: string;
  chainActionIntentId: string;
  chainId: number;
  destinationChainId: number;
  sourceToken: string;
  destinationToken: string;
  amount: string;
  provider: string;
  providerQuoteId?: string;
  sourceTxHash?: string;
  retryableTicketId?: string;
  messageId?: string;
}

/**
 * Create a bridge record linked to the owning action. Source confirmation is
 * recorded once, from the source receipt.
 */
export async function createChainBridgeIntent(input: CreateBridgeIntentInput, executor: Transaction | typeof db = db) {
  const [created] = await executor
    .insert(schema.chainBridgeIntent)
    .values({
      userId: input.userId,
      chainActionIntentId: input.chainActionIntentId,
      sourceChainId: input.chainId,
      destinationChainId: input.destinationChainId,
      sourceToken: input.sourceToken,
      destinationToken: input.destinationToken,
      amount: input.amount,
      provider: input.provider,
      ...(input.providerQuoteId ? { providerQuoteId: input.providerQuoteId } : {}),
      ...(input.sourceTxHash ? { sourceTxHash: input.sourceTxHash } : {}),
      ...(input.retryableTicketId ? { retryableTicketId: input.retryableTicketId } : {}),
      ...(input.messageId ? { messageId: input.messageId } : {}),
      status: input.sourceTxHash ? "source_pending" : "in_flight",
    })
    .returning();
  if (!created) throw new Error("Unable to create chain bridge intent");
  return created;
}

/**
 * Reconcile one bridge intent. Source-side transactions confirm through
 * receipts; canonical withdrawal claimability is driven by the actual
 * L2→L1 message status; retryables require real Arbitrum retryable status;
 * fast bridges complete when the destination tx confirms.
 */
export async function reconcileBridgeIntent(intentId: string): Promise<BridgeReconciledResult | null> {
  const intent = (
    await db.select().from(schema.chainBridgeIntent).where(eq(schema.chainBridgeIntent.id, intentId)).limit(1)
  )[0];
  if (!intent) return null;
  const sourceNetwork = networkForChainId(intent.sourceChainId);
  const destinationNetwork = networkForChainId(intent.destinationChainId);
  const unchanged = { intent, status: intent.status };

  if (intent.status === "completed" || intent.status === "failed") return { intent, status: intent.status };

  // An identifier on a destination/claim transaction is not a substitute for
  // a verified source receipt, including while a UserOperation is in flight.
  if (!intent.sourceTxHash || !sourceNetwork) return unchanged;
  const sourceTxHash = intent.sourceTxHash as Hex;
  const sourceReceipt = await readCanonicalReceipt(sourceNetwork, sourceTxHash);
  if (!sourceReceipt) return unchanged;
  if (sourceReceipt.status === "reverted") return advance(intent, "failed");
  if (sourceReceipt.status !== "success") return unchanged;
  if (intent.status === "source_pending") {
    return advance(intent, "source_confirmed", {
      sourceConfirmedAt: intent.sourceConfirmedAt ?? new Date(),
      sourceConfirmationBlock: sourceReceipt.blockNumber,
    });
  }
  // If the same source transaction was re-included, refresh its anchor before
  // trusting any downstream evidence; keep the original confirmation time.
  if (!intent.sourceConfirmedAt || intent.sourceConfirmationBlock !== sourceReceipt.blockNumber) {
    const status = intent.status === "claimable" || intent.status === "retryable_redeemable"
      ? "source_confirmed"
      : intent.status;
    return advance(intent, status, {
      sourceConfirmedAt: intent.sourceConfirmedAt ?? new Date(),
      sourceConfirmationBlock: sourceReceipt.blockNumber,
    });
  }
  if (!destinationNetwork) return unchanged;

  if (intent.provider === "arbitrum" && sourceNetwork.parentChainId === intent.destinationChainId) {
    const messageState = await readCanonicalMessageState(sourceNetwork, destinationNetwork, sourceTxHash, sourceReceipt.blockHash);
    if (messageState === "executed") return advance(intent, "completed");
    if (messageState === "confirmed") {
      if (intent.status === "claim_submitted") {
        // Only the outbox can prove this specific message was executed. A
        // reverted claim is retryable while the message remains confirmed.
        if (intent.claimTxHash &&
            (await readCanonicalReceipt(destinationNetwork, intent.claimTxHash as Hex))?.status === "reverted") {
          return advance(intent, "claimable");
        }
        return unchanged;
      }
      return intent.status === "claimable" ? unchanged : advance(intent, "claimable");
    }
    if (messageState === "unconfirmed" && intent.status === "claimable") return advance(intent, "source_confirmed");
    return unchanged;
  }

  if (destinationNetwork.parentChainId === intent.sourceChainId &&
      (intent.provider === "arbitrum" || intent.retryableTicketId)) {
    const deposit = await readL1ToL2MessageState(
      sourceNetwork, destinationNetwork, sourceTxHash, sourceReceipt.blockHash, intent.retryableTicketId,
    );
    if (deposit.status === "executed") {
      const receipt = await readCanonicalReceipt(destinationNetwork, deposit.transactionHash);
      if (receipt?.status === "success") {
        return advance(intent, "completed", { destinationTxHash: deposit.transactionHash.toLowerCase() });
      }
    } else if (deposit.status === "redeemable") {
      if (intent.status !== "retryable_redeemable" || intent.retryableTicketId === null) {
        return advance(intent, "retryable_redeemable", { retryableTicketId: deposit.ticketId });
      }
    } else if (deposit.status === "failed") {
      if (await readCanonicalReceipt(destinationNetwork, deposit.creationHash)) return advance(intent, "failed");
    } else if (deposit.status === "pending" && intent.status === "retryable_redeemable") {
      return advance(intent, "retryable_pending");
    }
    return unchanged;
  }

  if (intent.status === "claim_submitted" && intent.claimTxHash) {
    const receipt = await readCanonicalReceipt(destinationNetwork, intent.claimTxHash as Hex);
    if (receipt?.status === "success") return advance(intent, "completed");
    if (receipt?.status === "reverted") return advance(intent, "failed");
    return unchanged;
  }
  if (intent.destinationTxHash) {
    const receipt = await readCanonicalReceipt(destinationNetwork, intent.destinationTxHash as Hex);
    if (receipt?.status === "success") return advance(intent, "completed");
  }
  return unchanged;
}

async function readCanonicalReceipt(network: ChainNetwork, hash: Hex) {
  const client = getChainClients(network).public;
  const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  });
  if (!receipt) return null;
  if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
    throw new Error("RPC returned a bridge receipt for a different transaction");
  }
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  return block.hash?.toLowerCase() === receipt.blockHash.toLowerCase() ? receipt : null;
}

/**
 * Read the Nitro L2→L1 message status for a canonical withdrawal by locating
 * the ChildToParent event emitted by the source transaction.
 */
async function readCanonicalMessageState(
  l2Network: ChainNetwork,
  parentNetwork: ChainNetwork,
  sourceTxHash: Hex,
  sourceBlockHash: Hex,
): Promise<"unconfirmed" | "confirmed" | "executed" | "not_found"> {
  const rpcUrl = l2Network.rpcUrls.primary || l2Network.rpcUrls.publicFallback;
  if (!rpcUrl) throw new Error("RPC URL is not configured for the bridge");
  const l2Provider = new JsonRpcProvider(rpcUrl);
  const receipt = await l2Provider.getTransactionReceipt(sourceTxHash);
  if (!receipt || receipt.status !== 1 || receipt.transactionHash.toLowerCase() !== sourceTxHash.toLowerCase() ||
      receipt.blockHash.toLowerCase() !== sourceBlockHash.toLowerCase()) return "not_found";
  const events = new ChildTransactionReceipt({
    ...receipt,
    logs: receipt.logs.filter((item) => item.address.toLowerCase() === constants.ARB_SYS_ADDRESS &&
      item.blockHash.toLowerCase() === sourceBlockHash.toLowerCase() &&
      item.transactionHash.toLowerCase() === sourceTxHash.toLowerCase()),
  }).getChildToParentEvents();
  const [event] = events;
  if (!event || events.length !== 1) return "not_found";
  return readL2ToL1MessageState(parentNetwork, l2Network, event);
}

async function advance(
  intent: typeof schema.chainBridgeIntent.$inferSelect,
  status: (typeof schema.chainBridgeIntent.$inferSelect)["status"],
  extra?: Partial<Pick<typeof schema.chainBridgeIntent.$inferSelect,
    "sourceConfirmedAt" | "sourceConfirmationBlock" | "destinationTxHash" | "retryableTicketId">>,
): Promise<BridgeReconciledResult | null> {
  const [updated] = await db
    .update(schema.chainBridgeIntent)
    .set({
      status,
      ...extra,
      updatedAt: new Date(),
    })
    .where(and(
      eq(schema.chainBridgeIntent.id, intent.id),
      eq(schema.chainBridgeIntent.status, intent.status),
      sql`${schema.chainBridgeIntent.sourceTxHash} is not distinct from ${intent.sourceTxHash}`,
      sql`${schema.chainBridgeIntent.sourceConfirmationBlock} is not distinct from ${intent.sourceConfirmationBlock}`,
      intent.sourceConfirmedAt === null ? isNull(schema.chainBridgeIntent.sourceConfirmedAt) : undefined,
      sql`${schema.chainBridgeIntent.destinationTxHash} is not distinct from ${intent.destinationTxHash}`,
      sql`${schema.chainBridgeIntent.retryableTicketId} is not distinct from ${intent.retryableTicketId}`,
      sql`${schema.chainBridgeIntent.claimTxHash} is not distinct from ${intent.claimTxHash}`,
    ))
    .returning();
  const current = updated ?? (await db.select().from(schema.chainBridgeIntent).where(eq(schema.chainBridgeIntent.id, intent.id)).limit(1))[0];
  return current ? { intent: current, status: current.status } : null;
}

/** Enqueue reconciliation for every non-terminal bridge intent (§41.1). */
async function listNonTerminalBridgeIntents() {
  return db
    .select()
    .from(schema.chainBridgeIntent)
    .where(
      inArray(schema.chainBridgeIntent.status, [
        "source_pending",
        "source_confirmed",
        "in_flight",
        "retryable_pending",
        "retryable_redeemable",
        "destination_ready",
        "claimable",
        "claim_submitted",
      ]),
    );
}

/**
 * Periodic bridge sweep (§41.1): every non-terminal bridge intent gets a
 * deterministic reconcile job. A reconcile chain that exhausted its retries is
 * re-armed without removing an existing waiting, delayed or active job.
 */
export async function enqueueBridgeReconciliationSweep(): Promise<number> {
  const intents = await listNonTerminalBridgeIntents();
  if (intents.length === 0) return 0;
  const queue = await import("@robinhood-agent/queue");
  const { getQueue, jobNames, queueNames, chainBridgeReconciliationJobId } = queue;
  const bullmq = getQueue(queueNames.chainReconciliation);
  let enqueued = 0;
  for (const intent of intents) {
    const jobId = chainBridgeReconciliationJobId(intent.id);
    const job = await bullmq.getJob(jobId);
    if (!job) {
      await bullmq.add(
        jobNames.reconcileChainBridge,
        { bridgeIntentId: intent.id },
        {
          jobId,
          attempts: 20,
          backoff: { type: "exponential", delay: 30_000 },
          removeOnComplete: { age: 86_400, count: 1_000 },
          removeOnFail: { age: 604_800, count: 2_000 },
        },
      );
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
  if (enqueued > 0) log.info({ enqueued }, "bridge reconciliation sweep enqueued intents");
  return enqueued;
}
