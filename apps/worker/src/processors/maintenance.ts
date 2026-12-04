import { and, eq, gt, isNull, lt, lte, sql } from "drizzle-orm";
import { UnrecoverableError, type Job } from "bullmq";
import { externalReadCacheCounters } from "@robinhood-agent/cache";
import { rejectUnstartedDelegatedAction } from "@robinhood-agent/chain-service";
import { enqueueConversationSummary } from "@robinhood-agent/conversations";
import { EMAIL_DELIVERY_MAX_ATTEMPTS, db, externalReadMutationDiagnostics, replayOutboxBatch, rollupUsageForDay, schema } from "@robinhood-agent/db";
import { createLogger, hashIdentity } from "@robinhood-agent/logging";
import { mcpConnectionService } from "@robinhood-agent/mcp";
import { deliverA2aPushJobSchema, deliverEmailJobSchema, executeA2aTaskJobSchema, getQueue, jobNames, outboxTopics, queueNames, reconcileOrderJobId, reconcileOrderJobSchema, revalidateMcpConnectionJobSchema, summarizeConversationJobSchema, syncA2aRemoteTaskJobSchema } from "@robinhood-agent/queue";
import { enqueueStaleTradeReconciliation, expirePendingApprovals } from "@robinhood-agent/trade-service";
import { utcDayKey } from "@robinhood-agent/shared";
import { z } from "zod";
import { repairAutomationScheduling } from "../schedulers.js";

const log = createLogger({ component: "processor-maintenance" });
/** Expire stale approvals and rebuild usage daily rollups (§23.4). */
export async function processMaintenance(job: Job<{ kind?: string }>): Promise<void> {
  const { kind } = job.data;
  switch (kind) {
    case "mcp-health-sweep": {
      const { getEnv } = await import("@robinhood-agent/config");
      const generic = await db
        .select({ id: schema.mcpConnection.id, userId: schema.mcpConnection.userId })
        .from(schema.mcpConnection)
        .where(and(eq(schema.mcpConnection.enabled, true), isNull(schema.mcpConnection.deletedAt)));
      const robinhood = await db
        .select({ id: schema.robinhoodConnection.id, userId: schema.robinhoodConnection.userId })
        .from(schema.robinhoodConnection)
        .where(eq(schema.robinhoodConnection.enabled, true));
      const { getQueue, jobNames, queueNames, revalidateMcpConnectionJobId } = await import("@robinhood-agent/queue");
      const queue = getQueue(queueNames.maintenance);
      const sweepIntervalMs = getEnv().MCP_HEALTH_SWEEP_SECONDS * 1_000;
      const bucket = Math.floor(Date.now() / sweepIntervalMs);
      const maximumJitterMs = Math.min(300_000, Math.max(1_000, Math.floor(sweepIntervalMs / 4)));
      const candidates = [
        ...generic.map((row) => ({ ...row, driver: "generic" as const })),
        ...robinhood.map((row) => ({ ...row, driver: "robinhood" as const })),
      ];
      for (const candidate of candidates) {
        await queue.add(
          jobNames.revalidateMcpConnection,
          {
            kind: "mcp-revalidate",
            driver: candidate.driver,
            connectionId: candidate.id,
            userId: candidate.userId,
          },
          {
            jobId: revalidateMcpConnectionJobId(candidate.driver, candidate.id, bucket),
            delay: Math.floor(Math.random() * maximumJitterMs),
            attempts: 2,
            backoff: { type: "exponential", delay: 30_000 },
          },
        );
      }
      log.info({ candidates: candidates.length }, "scheduled MCP health and drift revalidation");
      return;
    }
    case "mcp-revalidate": {
      const data = revalidateMcpConnectionJobSchema.parse(job.data);
      try {
        if (data.driver === "generic") {
          await mcpConnectionService.discover(data.userId, data.connectionId, true);
        } else if (data.driver === "robinhood") {
          const { verifyRobinhoodMcpConnection } = await import("@robinhood-agent/robinhood");
          await verifyRobinhoodMcpConnection(data.userId, { reason: "health_check" });
        }
        log.info(
          { connectionHash: hashIdentity(data.connectionId), driver: data.driver },
          "MCP connection revalidated",
        );
      } catch (error) {
        log.warn(
          { err: error, connectionHash: hashIdentity(data.connectionId), driver: data.driver },
          "MCP connection revalidation failed",
        );
        throw error;
      }
      return;
    }
    case "expire-approvals": {
      const expired = await expirePendingApprovals();
      log.info({ expired }, "expired stale trade approvals");
      return;
    }
    case "expire-chain-approvals": {
      const {
        expireChainProposals,
        expirePendingChainApprovals,
        expireTokenLaunchDrafts,
        refreshTokenLaunchStatusGauges,
        releaseTerminalSpendReservations,
      } = await import("@robinhood-agent/chain-service");
      const [expired, tokenLaunchesExpired] = await Promise.all([
        expirePendingChainApprovals(),
        expireTokenLaunchDrafts(),
      ]);
      await refreshTokenLaunchStatusGauges().catch((error) =>
        log.warn({ err: error }, "token launch status gauge refresh failed"),
      );
      const proposals = await expireChainProposals();
      const released = await releaseTerminalSpendReservations();
      log.info(
        { expired, tokenLaunchesExpired, proposals, released },
        "expired stale chain approvals and proposals and released reservations",
      );
      return;
    }
    case "rollup-usage": {
      const scheduledAt = job.opts.prevMillis;
      if (scheduledAt === undefined || !Number.isFinite(new Date(scheduledAt).getTime())) {
        throw new UnrecoverableError("Usage rollup has no valid scheduled occurrence");
      }
      const day = utcDayKey(new Date(scheduledAt - 86_400_000));
      const { days, rows } = await rollupUsageForDay(day);
      log.info({ day, days, rows }, "usage daily rollup complete");
      return;
    }
    case "housekeeping": {
      const { sweepEmailMessages } = await import("@robinhood-agent/db");
      const [email, prunedSessions] = await Promise.all([
        sweepEmailMessages(),
        db.delete(schema.session).where(lte(schema.session.expiresAt, sql`now()`)),
      ]);
      log.info({ email, prunedSessions: prunedSessions.rowCount }, "email and session retention sweep complete");
      log.info(
        { cache: externalReadCacheCounters(), fences: await externalReadMutationDiagnostics() },
        "External read diagnostics",
      );
      return;
    }
    case "reconcile-trade-intents": {
      // Stale-intent sweep (§23.4): re-arms reconciliation for non-terminal
      // trade intents whose retry chain exhausted.
      const enqueued = await enqueueStaleTradeReconciliation();
      log.info({ enqueued }, "stale trade intent reconciliation sweep complete");
      return;
    }
    case "reconcile-chain-intents": {
      const { enqueueStartupChainReconciliation } = await import("@robinhood-agent/chain-service");
      const enqueued = await enqueueStartupChainReconciliation();
      log.info({ enqueued }, "stale chain intent reconciliation sweep complete");
      return;
    }
    case "reconcile-bridge-intents": {
      const { enqueueBridgeReconciliationSweep } = await import("@robinhood-agent/chain-service");
      const enqueued = await enqueueBridgeReconciliationSweep();
      log.info({ enqueued }, "bridge intent reconciliation sweep complete");
      return;
    }
    case "outbox-replay":
      return replayOutbox();
    case "email-outbox-replay": {
      const result = await replayOutboxBatch({
        topics: [outboxTopics.emailDeliveryRequested],
        includeTopics: true,
        limit: 100,
        dispatch: ({ payload }) => enqueueEmailDelivery(payload),
      });
      if (result.leaseLost || result.deadLettered) log.warn(result, "email outbox replay encountered failures");
      else if (result.processed) log.info(result, "email outbox replay complete");
      const recovered = await recoverPendingEmailDeliveries();
      if (recovered) log.info({ recovered }, "email delivery jobs recovered");
      return;
    }
    case "reconcile-automations":
      return repairAutomationScheduling();
    default:
      throw new UnrecoverableError(`Unknown maintenance job kind: ${kind}`);
  }
}

async function replayOutbox(): Promise<void> {
  const result = await replayOutboxBatch({
    topics: [outboxTopics.tokenAnalysisCollectRequested, outboxTopics.tokenAnalysisIndexRequested, outboxTopics.emailDeliveryRequested],
    includeTopics: false,
    limit: 500,
    dispatch: ({ topic, payload }) => dispatchOutboxTopic(topic, outboxPayload.parse(payload)),
  });
  if (result.leaseLost || result.deadLettered) log.warn(result, "outbox replay encountered failures");
  else log.info(result, "outbox replay complete");
}

const outboxPayload = z.record(z.string(), z.unknown());

const outboxHandlers = new Map<string, (payload: Record<string, unknown>) => Promise<void>>([
  [outboxTopics.tradeOrderReconcileRequested, handleTradeReconcile],
  [outboxTopics.conversationSummaryRequested, (payload) => {
    const { userId, conversationId } = summarizeConversationJobSchema.parse(payload);
    return enqueueConversationSummary(userId, conversationId);
  }],
  [outboxTopics.chainActionReconcileRequested, handleChainReconcile],
  [outboxTopics.chainActionExecutionRequested, handleChainExecution],
  [outboxTopics.a2aTaskExecuteRequested, (payload) => enqueueA2aTaskEvent(payload, false)],
  [outboxTopics.a2aTaskCancelRequested, (payload) => enqueueA2aTaskEvent(payload, true)],
  [outboxTopics.a2aRemoteTaskSyncRequested, handleA2aRemoteTaskSync],
  [outboxTopics.a2aPushDeliverRequested, handleA2aPushDelivery],
]);

async function dispatchOutboxTopic(topic: string, payload: Record<string, unknown>): Promise<void> {
  const handler = outboxHandlers.get(topic);
  if (!handler) throw new Error(`Unknown outbox topic: ${topic}`);
  await handler(payload);
}

const emailDelivery = schema.emailMessage;
const emailDeliveryPending = and(
  eq(emailDelivery.status, "pending"),
  gt(emailDelivery.expiresAt, sql`statement_timestamp()`),
  lt(emailDelivery.attempts, EMAIL_DELIVERY_MAX_ATTEMPTS),
);
const emailRecoveryBatchSize = 100;
let emailRecoveryCursor: { id: string; expiresAt: string } | undefined;

function emailDeliveryJobId(messageId: string) {
  return `email-${messageId}`;
}

async function findPendingEmailDelivery(messageId: string) {
  const [row] = await db.select({ id: emailDelivery.id }).from(emailDelivery)
    .where(and(eq(emailDelivery.id, messageId), emailDeliveryPending));
  return row;
}

async function enqueueEmailDelivery(payload: unknown): Promise<void> {
  const { messageId } = deliverEmailJobSchema.parse(payload);
  const deliverable = await findPendingEmailDelivery(messageId);
  if (deliverable) await addEmailDeliveryJob(deliverable.id, emailDeliveryJobId(deliverable.id));
}

async function addEmailDeliveryJob(messageId: string, jobId: string): Promise<void> {
  await getQueue(queueNames.emailDelivery).add(jobNames.deliverEmail, { messageId }, {
    jobId,
    attempts: 5,
    backoff: { type: "exponential", delay: 30_000 },
    removeOnComplete: { age: 604_800, count: 2_000 },
    removeOnFail: { age: 2_592_000, count: 5_000 },
  });
}

/** Recover work that outlived its queue entry without resetting active jobs or SMTP attempts. */
async function recoverPendingEmailDeliveries() {
  const cursor = emailRecoveryCursor;
  const rows = await db.select({
    id: emailDelivery.id,
    expiresAt: sql<string>`${emailDelivery.expiresAt}::text`,
  }).from(emailDelivery).where(and(
    emailDeliveryPending,
    cursor
      ? sql`(${emailDelivery.expiresAt}, ${emailDelivery.id}) > (${cursor.expiresAt}::timestamptz, ${cursor.id}::uuid)`
      : undefined,
  )).orderBy(emailDelivery.expiresAt, emailDelivery.id).limit(emailRecoveryBatchSize);

  let recovered = 0;
  if (rows.length) {
    const queue = getQueue(queueNames.emailDelivery);
    for (const row of rows) {
      emailRecoveryCursor = row;
      const jobId = emailDeliveryJobId(row.id);
      const job = await queue.getJob(jobId);
      if (!job) {
        if (!await findPendingEmailDelivery(row.id)) continue;
        await addEmailDeliveryJob(row.id, jobId);
      } else {
        const state = await job.getState();
        if (state !== "failed" && state !== "completed") continue;
        if (!await findPendingEmailDelivery(row.id)) continue;
        try {
          await job.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
        } catch (error) {
          if (await job.getState() === state) throw error;
          continue;
        }
      }
      recovered++;
    }
  }
  if (rows.length < emailRecoveryBatchSize) emailRecoveryCursor = undefined;
  return recovered;
}

async function handleTradeReconcile(payload: Record<string, unknown>): Promise<void> {
  const data = reconcileOrderJobSchema.parse(payload);
  await getQueue(queueNames.tradeReconciliation).add(
    jobNames.reconcileOrder,
    data,
    { jobId: reconcileOrderJobId(data.attemptId), attempts: 12, backoff: { type: "exponential", delay: 5_000 } },
  );
}

async function handleChainReconcile(payload: Record<string, unknown>): Promise<void> {
  const { getQueue, jobNames, queueNames, chainActionReconciliationJobId, reconcileChainActionJobSchema } = await import("@robinhood-agent/queue");
  const data = reconcileChainActionJobSchema.parse(payload);
  await getQueue(queueNames.chainReconciliation).add(
    jobNames.reconcileChainAction,
    data,
    { jobId: chainActionReconciliationJobId(data.attemptId), attempts: 12, backoff: { type: "exponential", delay: 5_000 } },
  );
}

const chainExecutionOutboxSchema = z.object({ userId: z.uuid(), intentId: z.uuid() });

async function handleChainExecution(payload: Record<string, unknown>): Promise<void> {
  const { userId, intentId } = chainExecutionOutboxSchema.parse(payload);
  await rejectUnstartedDelegatedAction(userId, intentId);
}

async function enqueueA2aTaskEvent(payload: Record<string, unknown>, cancellation: boolean): Promise<void> {
  const data = executeA2aTaskJobSchema.parse(payload);
  const { getQueue, jobNames, queueNames, executeA2aTaskJobId } = await import("@robinhood-agent/queue");
  const id = executeA2aTaskJobId(data.taskId, data.expectedStateRevision);
  await getQueue(queueNames.a2aTaskExecution).add(jobNames.executeA2aTask, data, {
    jobId: cancellation ? `${id}-cancel` : id,
    attempts: 1,
    removeOnComplete: true,
  });
}

async function handleA2aRemoteTaskSync(payload: Record<string, unknown>): Promise<void> {
  const data = syncA2aRemoteTaskJobSchema.parse(payload);
  const { getQueue, jobNames, queueNames, syncA2aRemoteTaskJobId } = await import("@robinhood-agent/queue");
  await getQueue(queueNames.a2aRemoteTaskSync).add(
    jobNames.syncA2aRemoteTask,
    data,
    {
      jobId: syncA2aRemoteTaskJobId(data.taskId, data.expectedStateRevision),
      attempts: 8,
      removeOnComplete: true,
      removeOnFail: true,
      backoff: { type: "exponential", delay: 5_000 },
    },
  );
}

async function handleA2aPushDelivery(payload: Record<string, unknown>): Promise<void> {
  const data = deliverA2aPushJobSchema.parse(payload);
  const { getQueue, jobNames, queueNames, deliverA2aPushJobId } = await import("@robinhood-agent/queue");
  await getQueue(queueNames.a2aPushDelivery).add(
    jobNames.deliverA2aPush,
    data,
    {
      jobId: deliverA2aPushJobId(data.deliveryId, data.expectedAttempt),
      removeOnComplete: true,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
    },
  );
}
