import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import { and, desc, eq, exists, getTableColumns, gt, gte, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { db, schema, openExternalReadMutation, finishExternalReadMutation, writeNotification } from "@robinhood-agent/db";
import { getQueue, jobNames, outboxTopics, queueNames, reconcileOrderJobId } from "@robinhood-agent/queue";
import { ApprovalExpired, ApprovalRequired, PolicyDenied, type TradeSource } from "@robinhood-agent/shared";
import {
  canonicalTradeIntent,
  makeClientIntentKey,
  makeExecutionIdempotencyKey,
  previewApprovalHash,
  tradeIntentInputSchema,
  type CanonicalTradeIntent,
  type TradeIntentInput,
} from "@robinhood-agent/trading";
import {
  cancelOrderByAssetClass,
  createRobinhoodMcpSession,
  getAgenticAccount,
  normalizedPreviewSchema,
  placeTradeIntent,
  reconcileBrokerOrder,
  reviewTradeIntent,
} from "@robinhood-agent/robinhood";
import type { NormalizedPreview } from "@robinhood-agent/robinhood";
import type { RobinhoodMcpSession } from "@robinhood-agent/robinhood";

export class TradePolicyError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "TradePolicyError";
  }
}

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type PolicyRow = typeof schema.tradingPolicy.$inferSelect;
type IntentRow = typeof schema.tradeIntent.$inferSelect;

const PREVIEWABLE_STATUSES: IntentRow["status"][] = ["draft", "preview_failed", "awaiting_approval", "approval_expired"];

function previewMatches(intent: IntentRow) {
  return and(
    eq(schema.tradeIntent.id, intent.id),
    eq(schema.tradeIntent.userId, intent.userId),
    eq(schema.tradeIntent.status, intent.status),
    intent.previewHash === null ? isNull(schema.tradeIntent.previewHash) : eq(schema.tradeIntent.previewHash, intent.previewHash),
  );
}

function cancellationPreview(intent: IntentRow) {
  return intent.previewPayload as { kind?: string; orderId?: string } | null;
}

async function withBrokerSession<T>(
  userId: string,
  session: RobinhoodMcpSession | undefined,
  run: (session: RobinhoodMcpSession) => Promise<T>,
): Promise<T> {
  const active = session ?? await createRobinhoodMcpSession(userId);
  try {
    if (active.connection.userId !== userId || active.connection.status !== "connected") {
      throw new TradePolicyError("Robinhood connection is not active for this user", "robinhood_not_connected");
    }
    return await run(active);
  } finally {
    if (!session) await active.client.close();
  }
}

async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

async function lockCurrentAutomationRun(tx: Tx, userId: string, runId: string | null | undefined): Promise<string> {
  if (!runId) throw new TradePolicyError("Automation trade has no evaluation run", "automation_changed");
  const [run] = await tx.select({ id: schema.automationRun.id }).from(schema.automationRun)
    .innerJoin(schema.automation, eq(schema.automation.id, schema.automationRun.automationId))
    .where(and(
      eq(schema.automationRun.id, runId), eq(schema.automation.userId, userId),
      eq(schema.automation.status, "active"), eq(schema.automationRun.status, "evaluating"),
      eq(schema.automation.currentVersion, schema.automationRun.automationVersion),
      eq(schema.automation.nextEvaluationAt, schema.automationRun.scheduledFor),
    )).for("update", { of: schema.automation });
  if (!run) throw new TradePolicyError("Automation changed before the trade could be triggered", "automation_changed");
  return run.id;
}

// ---------------------------------------------------------------------------
// Policy helpers (§11.2)
// ---------------------------------------------------------------------------
async function currentPolicy(tx: Tx, userId: string): Promise<PolicyRow> {
  let row = (await tx.select().from(schema.tradingPolicy).where(eq(schema.tradingPolicy.userId, userId)).limit(1))[0];
  if (!row) {
    const env = getEnv();
    [row] = await tx
      .insert(schema.tradingPolicy)
      .values({
        userId,
        mode: "confirm_all",
        equitiesEnabled: true,
        optionsEnabled: true,
        cryptoEnabled: true,
        maxSingleOrderNotional: env.DEFAULT_MAX_ORDER_NOTIONAL_USD,
        maxDailyPlacedNotional: env.DEFAULT_MAX_DAILY_NOTIONAL_USD,
        maxOpenOrders: 10,
        allowMarketOrders: true,
        confirmationTtlSeconds: env.TRADE_APPROVAL_TTL_SECONDS,
        autonomousEquitiesEnabled: false,
        autonomousCryptoEnabled: false,
        enforcedVersion: 1,
      })
      .returning();
  }
  if (!row) throw new TradePolicyError("Trading policy could not be initialized", "policy_missing");
  return row;
}

function autonomousAllowed(policy: PolicyRow, assetClass: "equity" | "option" | "crypto"): boolean {
  if (assetClass === "option") return false; // §11.2 options always require approval
  if (policy.mode === "confirm_all") return false;
  if (!policy.autonomousAcknowledgedAt || !policy.autonomousDisclosureVersion) return false;
  return assetClass === "equity" ? policy.autonomousEquitiesEnabled : policy.autonomousCryptoEnabled;
}

function policySnapshot(policy: PolicyRow): Record<string, unknown> {
  return {
    mode: policy.mode,
    equitiesEnabled: policy.equitiesEnabled,
    optionsEnabled: policy.optionsEnabled,
    cryptoEnabled: policy.cryptoEnabled,
    maxSingleOrderNotional: policy.maxSingleOrderNotional,
    maxDailyPlacedNotional: policy.maxDailyPlacedNotional,
    maxOpenOrders: policy.maxOpenOrders,
    allowMarketOrders: policy.allowMarketOrders,
    confirmationTtlSeconds: policy.confirmationTtlSeconds,
    autonomousEquitiesEnabled: policy.autonomousEquitiesEnabled,
    autonomousCryptoEnabled: policy.autonomousCryptoEnabled,
    autonomousDisclosureVersion: policy.autonomousDisclosureVersion,
    enforcedVersion: policy.enforcedVersion,
  };
}

function materialFields(intent: IntentRow): Record<string, string | boolean | null> {
  return {
    assetClass: intent.assetClass,
    symbol: intent.symbol,
    side: intent.side,
    quantity: intent.quantity,
    notionalUsd: intent.notionalUsd,
    orderType: intent.orderType,
    limitPrice: intent.limitPrice,
    stopPrice: intent.stopPrice,
    timeInForce: intent.timeInForce,
  };
}

function storedIntent(intent: IntentRow): Record<string, string | boolean | null> {
  return {
    assetClass: intent.assetClass,
    symbol: intent.symbol,
    optionSymbol: intent.instrumentKey,
    currencyPairId: intent.instrumentKey,
    side: intent.side,
    quantity: intent.quantity,
    notionalUsd: intent.notionalUsd,
    orderType: intent.orderType,
    limitPrice: intent.limitPrice,
    stopPrice: intent.stopPrice,
    timeInForce: intent.timeInForce ?? "day",
    extendedHours: false,
  };
}

function canonicalFromIntent(intent: IntentRow): CanonicalTradeIntent {
  return {
    assetClass: intent.assetClass,
    symbol: intent.assetClass === "equity" ? intent.symbol : null,
    optionSymbol: intent.assetClass === "option" ? intent.instrumentKey : null,
    currencyPairId: intent.assetClass === "crypto" ? intent.instrumentKey : null,
    side: intent.side,
    quantity: intent.quantity,
    notionalUsd: intent.notionalUsd,
    orderType: intent.orderType,
    limitPrice: intent.limitPrice,
    stopPrice: intent.stopPrice,
    timeInForce: intent.timeInForce ?? "day",
    extendedHours: false,
  };
}

function instrumentLabel(intent: IntentRow): string {
  return intent.symbol || intent.instrumentKey || "UNKNOWN";
}

function hashHex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// ---------------------------------------------------------------------------
// Intent lifecycle (§11.3, §11.4)
// ---------------------------------------------------------------------------
export async function createTradeIntent(
  userId: string,
  raw: TradeIntentInput,
  input: { source: TradeSource; runId?: string; conversationId?: string; automationRunId?: string } = {
    source: "chat",
  },
  session?: RobinhoodMcpSession,
): Promise<IntentRow> {
  const parsed = tradeIntentInputSchema.parse(raw);
  const canonical = canonicalTradeIntent(parsed);
  const { connectionId, accountId } = await withBrokerSession(userId, session, async (active) => ({
    connectionId: active.connection.id,
    accountId: (await getAgenticAccount(userId, active)).account_number,
  }));
  const symbol = canonical.symbol ?? canonical.optionSymbol ?? canonical.currencyPairId ?? "UNKNOWN";
  const instrumentKey = canonical.optionSymbol ?? canonical.currencyPairId ?? symbol;
  return db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-user:${userId}`);
    const automationRunId = input.source === "automation" ? await lockCurrentAutomationRun(tx, userId, input.automationRunId) : undefined;
    const clientIdempotencyKey = automationRunId ? `automation-${automationRunId}` : makeClientIntentKey();
    if (automationRunId) {
      const [existing] = await tx.select().from(schema.tradeIntent).where(and(
        eq(schema.tradeIntent.userId, userId), eq(schema.tradeIntent.clientIdempotencyKey, clientIdempotencyKey),
      )).limit(1);
      if (existing) return existing;
    }
    const policy = await currentPolicy(tx, userId);
    if (canonical.orderType === "market" && !policy.allowMarketOrders) {
      throw new TradePolicyError("Market orders are disabled by policy", "market_orders_disabled");
    }
    if (canonical.notionalUsd && new Decimal(canonical.notionalUsd).gt(policy.maxSingleOrderNotional)) {
      throw new TradePolicyError("Order notional exceeds the configured per-order limit", "order_notional_limit");
    }
    const [created] = await tx
      .insert(schema.tradeIntent)
      .values({
        userId,
        robinhoodConnectionId: connectionId,
        ...(input.runId ? { runId: input.runId } : {}),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        ...(automationRunId ? { automationRunId } : {}),
        source: input.source,
        assetClass: canonical.assetClass,
        status: "draft",
        accountId,
        instrumentKey,
        symbol,
        side: canonical.side,
        orderType: canonical.orderType,
        timeInForce: canonical.timeInForce,
        quantity: canonical.quantity,
        notionalUsd: canonical.notionalUsd,
        limitPrice: canonical.limitPrice,
        stopPrice: canonical.stopPrice,
        policyId: policy.userId,
        policyVersion: policy.enforcedVersion,
        policySnapshot: policySnapshot(policy),
        clientIdempotencyKey,
      })
      .returning();
    if (!created) throw new Error("Unable to create trade intent");
    if (automationRunId) {
      await tx.update(schema.automationRun).set({ tradeIntentId: created.id }).where(eq(schema.automationRun.id, automationRunId));
    }
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "agent",
      eventType: "trade.intent.created",
      entityType: "trade_intent",
      entityId: created.id,
      metadataRedacted: {
        canonicalHash: created.clientIdempotencyKey,
        policyVersion: policy.enforcedVersion,
        assetClass: created.assetClass,
        symbol: created.symbol,
      },
    });
    return created;
  });
}

export async function previewTradeIntent(
  userId: string,
  tradeIntentId: string,
  session?: RobinhoodMcpSession,
  onAutomationReview?: (tx: Tx) => Promise<void>,
): Promise<IntentRow> {
  const intent = (
    await db
      .select()
      .from(schema.tradeIntent)
      .where(and(eq(schema.tradeIntent.id, tradeIntentId), eq(schema.tradeIntent.userId, userId)))
      .limit(1)
  )[0];
  if (!intent) throw new TradePolicyError("Trade intent does not exist", "intent_missing");

  if (!PREVIEWABLE_STATUSES.includes(intent.status) || cancellationPreview(intent)?.kind === "cancel") {
    throw new TradePolicyError(`Trade intent cannot be previewed from ${intent.status}`, "invalid_state");
  }
  const result = await withBrokerSession(userId, session, async (active) => {
    if (intent.robinhoodConnectionId !== active.connection.id) {
      throw new TradePolicyError("The brokerage connection changed; create a new preview", "robinhood_not_connected");
    }
    try {
      return await reviewTradeIntent(userId, storedIntent(intent), active);
    } catch (error) {
      // A failed refresh is not a replacement for an already published preview.
      if (intent.status === "draft") {
        await db
          .update(schema.tradeIntent)
          .set({ status: "preview_failed", updatedAt: new Date() })
          .where(previewMatches(intent));
      }
      throw error;
    }
  });
  if (result.accountNumber !== intent.accountId) {
    throw new TradePolicyError("The brokerage account changed; create a new trade intent", "broker_account_changed");
  }
  return recordTradePreview(intent, result.preview, onAutomationReview);
}

async function recordTradePreview(
  intent: IntentRow,
  rawPreview: NormalizedPreview,
  onAutomationReview?: (tx: Tx) => Promise<void>,
): Promise<IntentRow> {
  const preview = normalizedPreviewSchema.parse(rawPreview);
  const { userId } = intent;
  const outcome = await db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-user:${userId}`);
    await advisoryLock(tx, `trade-intent:${intent.id}`);
    if (intent.source === "automation" && (onAutomationReview || !intent.previewHash)) {
      await lockCurrentAutomationRun(tx, userId, intent.automationRunId);
      if (!onAutomationReview) throw new TradePolicyError("Only the evaluating automation can prepare this trade", "automation_changed");
    }
    const now = new Date(Math.max(Date.now(), (intent.previewedAt?.getTime() ?? 0) + 1));
    const policy = await currentPolicy(tx, userId);

    const estimated = new Decimal(preview.estimatedNotionalUsd);
    if (!estimated.isFinite() || !estimated.isPositive()) {
      throw new TradePolicyError("Preview returned an invalid order notional", "invalid_preview_notional");
    }
    const denied = await evaluatePolicy(tx, userId, policy, intent, estimated, preview, sql`statement_timestamp()`);
    const ttlSeconds = policy.confirmationTtlSeconds;
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    const hash = previewApprovalHash({
      userId,
      robinhoodConnectionId: intent.robinhoodConnectionId,
      policyVersion: policy.enforcedVersion,
      tradeIntent: canonicalFromIntent(intent),
      preview,
      previewTimestamp: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });

    if (denied) {
      const [updated] = await tx
        .update(schema.tradeIntent)
        .set({
          status: "policy_denied",
          previewPayload: preview,
          previewHash: hash,
          previewedAt: now,
          previewExpiresAt: expiresAt,
          policyVersion: policy.enforcedVersion,
          policySnapshot: policySnapshot(policy),
          updatedAt: now,
        })
        .where(previewMatches(intent))
        .returning({ id: schema.tradeIntent.id });
      if (!updated) throw new TradePolicyError("Trade preview lost a concurrent state transition", "preview_conflict");
      await tx.insert(schema.auditEvent).values({
        userId,
        actorType: "system",
        eventType: "trade.policy_denied",
        entityType: "trade_intent",
        entityId: intent.id,
        metadataRedacted: {
          reason: denied.reason,
          code: denied.code,
          previewHash: hash,
          policyVersion: policy.enforcedVersion,
        },
      });
      return new PolicyDenied(denied.message, { code: denied.code });
    }

    // Autonomous approval applies ONLY to automation-originated intents (§17).
    // An interactive chat trade must never become autonomous merely because
    // the account policy allows autonomous trading; a chat intent goes to
    // explicit approval so it can never end up approved-but-neither-submitted
    // nor-presented.
    const auto = !!onAutomationReview && intent.source === "automation" && autonomousAllowed(policy, intent.assetClass);
    const status = auto ? "approved" : "awaiting_approval";
    const [updated] = await tx
      .update(schema.tradeIntent)
      .set({
        status,
        previewPayload: preview,
        previewHash: hash,
        previewedAt: now,
        previewExpiresAt: expiresAt,
        policyVersion: policy.enforcedVersion,
        policySnapshot: policySnapshot(policy),
        updatedAt: now,
      })
      .where(previewMatches(intent))
      .returning();
    if (!updated) throw new TradePolicyError("Trade preview lost a concurrent state transition", "preview_conflict");
    if (intent.runId) {
      await tx.update(schema.agentRun).set({ modelPinned: true }).where(eq(schema.agentRun.id, intent.runId));
    }
    if (auto) {
      await tx.insert(schema.tradeApproval).values({
        tradeIntentId: intent.id,
        userId,
        status: "approved",
        source: "policy",
        boundPreviewHash: hash,
        policyVersion: policy.enforcedVersion,
        materialFields: materialFields(updated),
        expiresAt,
        decisionAt: now,
      });
    }
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "system",
      eventType: auto ? "trade.preview.policy_approved" : "trade.preview.awaiting_approval",
      entityType: "trade_intent",
      entityId: intent.id,
      metadataRedacted: {
        previewHash: hash,
        expiresAt: expiresAt.toISOString(),
        policyVersion: policy.enforcedVersion,
      },
    });
    if (!auto) {
      if (onAutomationReview) await onAutomationReview(tx);
      else await writeNotification(tx, userId, "trade_approval");
    }
    return updated;
  });
  if (outcome instanceof PolicyDenied) throw outcome;
  return outcome;
}

type PolicyDenial = { code: string; message: string; reason: string } | null;

async function evaluatePolicy(
  tx: Tx,
  userId: string,
  policy: PolicyRow,
  intent: IntentRow,
  estimated: Decimal,
  preview: NormalizedPreview,
  accountingTime: SQL,
): Promise<PolicyDenial> {
  if (!policy.equitiesEnabled && intent.assetClass === "equity") {
    return { code: "asset_class_disabled", message: "Equity trading is disabled by policy", reason: "asset_class" };
  }
  if (!policy.optionsEnabled && intent.assetClass === "option") {
    return { code: "asset_class_disabled", message: "Options trading is disabled by policy", reason: "asset_class" };
  }
  if (!policy.cryptoEnabled && intent.assetClass === "crypto") {
    return { code: "asset_class_disabled", message: "Crypto trading is disabled by policy", reason: "asset_class" };
  }
  if (intent.orderType === "market" && !policy.allowMarketOrders) {
    return { code: "market_orders_disabled", message: "Market orders are disabled by policy", reason: "order_type" };
  }
  if (estimated.gt(policy.maxSingleOrderNotional)) {
    return {
      code: "order_notional_limit",
      message: "Preview exceeds the configured per-order limit",
      reason: "notional_limit",
    };
  }
  if (preview.buyingPowerUsd && intent.side === "buy" && estimated.gt(preview.buyingPowerUsd)) {
    return { code: "buying_power", message: "Preview exceeds current buying power", reason: "buying_power" };
  }
  const startOfDay = sql`date_trunc('day', ${accountingTime}, 'UTC')`;
  const [row] = await tx
    .select({
      total: sql<string>`coalesce(sum(cast(${schema.tradeIntent.previewPayload}->>'estimatedNotionalUsd' as numeric)), '0')`,
    })
    .from(schema.tradeIntent)
    .innerJoin(schema.executionAttempt, eq(schema.executionAttempt.tradeIntentId, schema.tradeIntent.id))
    .where(
      and(
        eq(schema.tradeIntent.userId, userId),
        gte(schema.executionAttempt.requestedAt, startOfDay),
        lt(schema.executionAttempt.requestedAt, sql`${startOfDay} + interval '24 hours'`),
        inArray(schema.executionAttempt.result, ["pending", "accepted", "ambiguous"]),
        sql`${schema.tradeIntent.previewPayload}->>'kind' is distinct from 'cancel'`,
      ),
    );
  const daily = new Decimal(row?.total ?? "0");
  if (daily.plus(estimated).gt(policy.maxDailyPlacedNotional)) {
    return {
      code: "daily_notional_limit",
      message: "Preview would exceed the configured daily notional limit",
      reason: "daily_limit",
    };
  }
  const open = await tx
    .select({ count: sql<number>`count(*)` })
    .from(schema.tradeIntent)
    .where(
      and(
        eq(schema.tradeIntent.userId, userId),
        inArray(schema.tradeIntent.status, ["submitted", "executing", "reconciliation_required", "submission_unknown"]),
        sql`${schema.tradeIntent.previewPayload}->>'kind' is distinct from 'cancel'`,
      ),
    );
  const openCount = Number(open[0]?.count ?? 0);
  if (openCount >= policy.maxOpenOrders) {
    return { code: "open_orders_limit", message: "The configured open-order limit is reached", reason: "open_orders" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Approvals (§11.4, §11.5)
// ---------------------------------------------------------------------------
function boundApproval(intent: IntentRow, previewHash: string) {
  return and(
    eq(schema.tradeApproval.tradeIntentId, intent.id),
    eq(schema.tradeApproval.userId, intent.userId),
    eq(schema.tradeApproval.status, "approved"),
    eq(schema.tradeApproval.boundPreviewHash, previewHash),
  );
}

async function lockReviewedIntent(tx: Tx, userId: string, tradeIntentId: string, previewHash: string) {
  await advisoryLock(tx, `trade-intent:${tradeIntentId}`);
  const [intent] = await tx.select().from(schema.tradeIntent)
    .where(and(eq(schema.tradeIntent.id, tradeIntentId), eq(schema.tradeIntent.userId, userId)))
    .limit(1).for("update");
  if (!intent || !intent.previewHash || !intent.previewExpiresAt) {
    throw new TradePolicyError("Trade has no preview to review", "invalid_state");
  }
  if (intent.previewHash !== previewHash) {
    throw new TradePolicyError("Trade preview changed; review the current preview before deciding", "approval_conflict");
  }
  return { ...intent, previewHash: intent.previewHash, previewExpiresAt: intent.previewExpiresAt };
}

async function expireReviewedIntent(tx: Tx, intent: IntentRow, now: Date) {
  await tx.update(schema.tradeIntent).set({ status: "approval_expired", updatedAt: now }).where(previewMatches(intent));
  return new ApprovalExpired();
}

export async function approveTradeIntent(
  userId: string,
  tradeIntentId: string,
  input: { previewHash: string; freshSessionCreatedAt: Date; sessionId: string; ipHash: string; stepUpMethod?: string },
) {
  const outcome = await db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-user:${userId}`);
    const intent = await lockReviewedIntent(tx, userId, tradeIntentId, input.previewHash);
    const now = new Date();
    if (intent.status === "approval_expired") return new ApprovalExpired();
    if ((intent.status === "awaiting_approval" || intent.status === "approved") && intent.previewExpiresAt <= now) {
      return expireReviewedIntent(tx, intent, now);
    }
    if (intent.status !== "awaiting_approval") {
      // Resume an explicit, same-preview approval after a dropped response.
      // Execution still checks for the one durable attempt before dispatch.
      if (intent.status === "approved" || isReconciliationStatus(intent.status) || isTerminalTradeStatus(intent.status)) {
        const [approval] = await tx.select().from(schema.tradeApproval)
          .where(and(boundApproval(intent, intent.previewHash), eq(schema.tradeApproval.source, "user")))
          .orderBy(desc(schema.tradeApproval.createdAt)).limit(1);
        if (approval) return { intent, approval };
      }
      throw new TradePolicyError("Trade is not awaiting approval", "invalid_state");
    }
    const policy = await currentPolicy(tx, userId);
    if (policy.enforcedVersion !== intent.policyVersion) {
      throw new TradePolicyError("Trading policy changed; a new preview is required", "policy_changed");
    }
    const [approval] = await tx
      .insert(schema.tradeApproval)
      .values({
        tradeIntentId: intent.id,
        userId,
        status: "approved",
        source: "user",
        boundPreviewHash: intent.previewHash,
        policyVersion: policy.enforcedVersion,
        materialFields: materialFields(intent),
        expiresAt: intent.previewExpiresAt,
        decisionAt: now,
        decisionSessionId: input.sessionId,
        decisionIpHash: input.ipHash,
        stepUpMethod: input.stepUpMethod ?? null,
      })
      .returning();
    const [updated] = await tx
      .update(schema.tradeIntent)
      .set({ status: "approved", updatedAt: now })
      .where(previewMatches(intent))
      .returning();
    if (!updated || !approval)
      throw new TradePolicyError("Trade approval lost a concurrent state transition", "approval_conflict");
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "user",
      eventType: "trade.approved",
      entityType: "trade_intent",
      entityId: intent.id,
      metadataRedacted: {
        previewHash: intent.previewHash,
        approvalId: approval.id,
        sessionIdHash: input.sessionId,
        stepUpMethod: input.stepUpMethod ?? null,
      },
    });
    return { intent: updated, approval };
  });
  if (outcome instanceof ApprovalExpired) throw outcome;
  return outcome;
}

export async function rejectTradeIntent(userId: string, tradeIntentId: string, previewHash: string) {
  const outcome = await db.transaction(async (tx) => {
    const intent = await lockReviewedIntent(tx, userId, tradeIntentId, previewHash);
    if (intent.status === "approval_denied") return intent;
    if (intent.status === "approval_expired") return new ApprovalExpired();
    if (intent.status !== "awaiting_approval") {
      throw new TradePolicyError("Trade is not awaiting approval", "invalid_state");
    }
    const now = new Date();
    if (intent.previewExpiresAt <= now) return expireReviewedIntent(tx, intent, now);
    await tx.insert(schema.tradeApproval).values({
      tradeIntentId: intent.id,
      userId,
      status: "denied",
      source: "user",
      boundPreviewHash: intent.previewHash,
      policyVersion: intent.policyVersion,
      materialFields: materialFields(intent),
      expiresAt: intent.previewExpiresAt,
      decisionAt: now,
    });
    const [updated] = await tx
      .update(schema.tradeIntent)
      .set({ status: "approval_denied", updatedAt: now })
      .where(previewMatches(intent))
      .returning();
    if (!updated) throw new TradePolicyError("Trade rejection lost a concurrent state transition", "approval_conflict");
    return updated;
  });
  if (outcome instanceof ApprovalExpired) throw outcome;
  return outcome;
}

export async function expirePendingApprovals(userId?: string): Promise<number> {
  // An approval whose request stopped before creating an execution attempt
  // must expire too; executing intents are never reclaimed for submission.
  const where = and(
    inArray(schema.tradeIntent.status, ["awaiting_approval", "approved"]),
    sql`${schema.tradeIntent.previewExpiresAt} <= now()`,
    ...(userId ? [eq(schema.tradeIntent.userId, userId)] : []),
  );
  const updated = await db
    .update(schema.tradeIntent)
    .set({ status: "approval_expired", updatedAt: new Date() })
    .where(where)
    .returning({ id: schema.tradeIntent.id });
  return updated.length;
}

// ---------------------------------------------------------------------------
// Execution (§11.4, §11.6)
// ---------------------------------------------------------------------------
type Execution = { intent: IntentRow; attempt: typeof schema.executionAttempt.$inferSelect };
type ExecutionKind = "placement" | "cancel";

async function latestExecution(query: Db | Tx, userId: string, tradeIntentId: string): Promise<Execution | undefined> {
  const [execution] = await query.select({ intent: schema.tradeIntent, attempt: schema.executionAttempt })
    .from(schema.tradeIntent)
    .innerJoin(schema.executionAttempt, eq(schema.executionAttempt.tradeIntentId, schema.tradeIntent.id))
    .where(and(eq(schema.tradeIntent.id, tradeIntentId), eq(schema.tradeIntent.userId, userId)))
    .orderBy(desc(schema.executionAttempt.attemptNumber)).limit(1);
  return execution;
}

function executionIsAmbiguous(execution: Execution): boolean {
  return execution.attempt.result === "pending" || execution.attempt.result === "ambiguous";
}

function existingSubmission(execution: Execution) {
  return {
    intent: execution.intent, attempt: execution.attempt, submitted: false as const,
    reason: "existing_attempt" as const, ambiguous: executionIsAmbiguous(execution),
  };
}

async function findExistingSubmission(userId: string, tradeIntentId: string, kind: ExecutionKind, previewHash: string) {
  const execution = await latestExecution(db, userId, tradeIntentId);
  if (!execution) return;
  if ((cancellationPreview(execution.intent)?.kind === "cancel") !== (kind === "cancel")) {
    throw new TradePolicyError("Trade intent does not match this operation", "invalid_state");
  }
  if (execution.intent.previewHash !== previewHash) {
    throw new TradePolicyError("Trade preview changed before execution", "approval_conflict");
  }
  return existingSubmission(execution);
}

async function beginExecutionAttempt(
  userId: string, tradeIntentId: string, kind: ExecutionKind, previewHash: string, connectionId: string, accountNumber: string,
  onAutomationExecution?: (tx: Tx) => Promise<void>,
) {
  return db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-user:${userId}`);
    await advisoryLock(tx, `trade-intent:${tradeIntentId}`);
    const intent = (
      await tx
        .select()
        .from(schema.tradeIntent)
        .where(and(eq(schema.tradeIntent.id, tradeIntentId), eq(schema.tradeIntent.userId, userId)))
        .limit(1).for("update")
    )[0];
    if (!intent) throw new TradePolicyError("Trade intent does not exist", "intent_missing");
    const cancel = cancellationPreview(intent);
    if (!intent.previewHash || (cancel?.kind === "cancel") !== (kind === "cancel")) {
      throw new TradePolicyError("Trade intent does not match this operation", "invalid_state");
    }
    if (intent.previewHash !== previewHash) {
      throw new TradePolicyError("Trade preview changed before execution", "approval_conflict");
    }
    if (intent.robinhoodConnectionId !== connectionId) throw new TradePolicyError("The brokerage connection changed; create a new preview", "robinhood_not_connected");
    if (!intent.accountId || intent.accountId !== accountNumber) {
      throw new TradePolicyError("The brokerage account changed; create a new trade intent", "broker_account_changed");
    }
    const orderId = kind === "cancel" ? cancel?.orderId : undefined;
    if (kind === "cancel" && !orderId) throw new TradePolicyError("Cancellation intent is missing its bound order id", "cancel_missing_order");
    const existing = (
      await tx
        .select()
        .from(schema.executionAttempt)
        .where(eq(schema.executionAttempt.tradeIntentId, tradeIntentId))
        .orderBy(desc(schema.executionAttempt.attemptNumber))
        .limit(1)
    )[0];
    if (existing) return { intent, attempt: existing, created: false as const, orderId };
    if (intent.status === "approval_expired") throw new ApprovalExpired();
    if (intent.status !== "approved") {
      throw new TradePolicyError("Trade is not approved for execution", "not_approved");
    }
    const approval = (
      await tx
        .select()
        .from(schema.tradeApproval)
        .where(boundApproval(intent, intent.previewHash))
        .orderBy(desc(schema.tradeApproval.createdAt))
        .limit(1)
    )[0];
    if (!approval) {
      throw new ApprovalExpired("Approval is absent, mismatched, or expired");
    }
    const policy = await currentPolicy(tx, userId);
    if (policy.enforcedVersion !== intent.policyVersion || approval.policyVersion !== intent.policyVersion) {
      throw new TradePolicyError("Trading policy changed; a new preview is required", "policy_changed");
    }
    if (intent.source === "automation" && approval.source === "policy") {
      await lockCurrentAutomationRun(tx, userId, intent.automationRunId);
      if (!onAutomationExecution) throw new TradePolicyError("Only the evaluating automation can execute this trade", "automation_changed");
    }
    // Transaction timestamps precede advisory lock waits. Charge and record
    // this attempt at the same admission instant, even across UTC midnight.
    const { rows: [clock] } = await tx.execute<{ instant: string }>(sql`select clock_timestamp()::text as instant`);
    if (!clock) throw new Error("Unable to read the database admission time");
    const accountingTime = sql`${clock.instant}::timestamptz`;
    if (kind === "placement") {
      const preview = normalizedPreviewSchema.parse(intent.previewPayload);
      const denied = await evaluatePolicy(tx, userId, policy, intent, new Decimal(preview.estimatedNotionalUsd), preview, accountingTime);
      if (denied) throw new PolicyDenied(denied.message, { code: denied.code });
    } else {
      // Do not replay a cancellation for the same broker order through a
      // separate intent. The user lock serializes admission across intents.
      const [prior] = await tx.select({ id: schema.executionAttempt.id }).from(schema.executionAttempt)
        .innerJoin(schema.tradeIntent, eq(schema.tradeIntent.id, schema.executionAttempt.tradeIntentId))
        .where(and(
          eq(schema.tradeIntent.userId, userId),
          eq(schema.tradeIntent.accountId, accountNumber),
          eq(schema.tradeIntent.assetClass, intent.assetClass),
          sql`${schema.executionAttempt.requestPayload}->>'kind' = 'cancel'`,
          sql`${schema.executionAttempt.requestPayload}->>'orderId' = ${orderId}`,
        )).limit(1);
      if (prior) throw new TradePolicyError("A cancellation was already attempted for this order", "cancel_already_attempted");
    }
    const [updated] = await tx
      .update(schema.tradeIntent)
      .set({ status: "executing", updatedAt: new Date() })
      .where(and(previewMatches(intent), gt(schema.tradeIntent.previewExpiresAt, sql`clock_timestamp()`),
        sql`${approval.expiresAt.toISOString()}::timestamptz > clock_timestamp()`))
      .returning();
    if (!updated) throw new ApprovalExpired();
    const requestPayload = kind === "cancel"
      ? { kind, orderId }
      : { assetClass: intent.assetClass, symbol: instrumentLabel(intent), previewHash: intent.previewHash };
    const [attempt] = await tx
      .insert(schema.executionAttempt)
      .values({
        tradeIntentId,
        approvalId: approval.id,
        attemptNumber: 1,
        idempotencyKey: makeExecutionIdempotencyKey(tradeIntentId, intent.previewHash),
        requestPayload,
        requestedAt: accountingTime,
        result: "pending",
      })
      .returning();
    if (!attempt) throw new Error("Unable to create execution attempt");
    await openExternalReadMutation(tx, connectionId, `execution-attempt:${attempt.id}`, "broker_execution");
    if (onAutomationExecution) await onAutomationExecution(tx);
    return { intent: updated, attempt, created: true as const, orderId };
  });
}

const NON_TERMINAL_TRADE_STATUSES = [
  "submitted",
  "executing",
  "reconciliation_required",
  "submission_unknown",
  "cancel_pending",
] as const;

function isReconciliationStatus(status: IntentRow["status"]) {
  return NON_TERMINAL_TRADE_STATUSES.some((candidate) => candidate === status);
}

function isTerminalTradeStatus(status: IntentRow["status"]) {
  return status === "completed" || status === "canceled" || status === "rejected";
}

const STALE_EXECUTION_MS = 5 * 60_000;
const RECONCILIATION_IDENTITY_MISSING = "reconciliation_identity_missing";

/**
 * Periodic stale-intent sweep (§23.4): re-arms deterministic reconciliation
 * for stale non-terminal intents. Re-arm finished jobs without removing
 * delayed, waiting, or active jobs or resetting their backoff.
 */
export async function enqueueStaleTradeReconciliation(): Promise<number> {
  const lastActivity = sql`greatest(t.last_reconciled_at, t.updated_at)`;
  const queue = getQueue(queueNames.tradeReconciliation);
  const pageSize = 500;
  let enqueued = 0;
  let cursor: { lastActivity: string; tradeIntentId: string } | undefined;
  while (enqueued < pageSize) {
    const { rows } = await db.execute<{
      tradeIntentId: string;
      userId: string;
      attemptId: string;
      lastActivity: string;
    }>(sql`
      select t.id as "tradeIntentId", t.user_id as "userId", latest.id as "attemptId",
        ${lastActivity}::text as "lastActivity"
      from trade_intents t
      join lateral (
        select ea.id, ea.error_code
        from execution_attempts ea
        where ea.trade_intent_id = t.id
        order by ea.attempt_number desc
        limit 1
      ) latest on true
      where t.status in (${sql.join(
        NON_TERMINAL_TRADE_STATUSES.map((status) => sql`${status}::trade_status`),
        sql`, `,
      )})
        and latest.error_code is distinct from ${RECONCILIATION_IDENTITY_MISSING}
        and ${lastActivity} < now() - ${STALE_EXECUTION_MS}::int * interval '1 millisecond'
        ${cursor ? sql`and (${lastActivity}, t.id) > (${cursor.lastActivity}::timestamptz, ${cursor.tradeIntentId}::uuid)` : sql.empty()}
      order by ${lastActivity}, t.id
      limit ${pageSize}
    `);
    for (const row of rows) {
      const jobId = reconcileOrderJobId(row.attemptId);
      const job = await queue.getJob(jobId);
      if (!job) {
        await queue.add(
          jobNames.reconcileOrder,
          { userId: row.userId, tradeIntentId: row.tradeIntentId, attemptId: row.attemptId },
          { jobId, attempts: 12, backoff: { type: "exponential", delay: 5_000 } },
        );
      } else {
        const state = await job.getState();
        if (state !== "failed" && state !== "completed") continue;
        try {
          await job.retry(state, { resetAttemptsMade: true, resetAttemptsStarted: true });
        } catch (error) {
          if (await job.getState() === state) throw error;
          continue;
        }
      }
      enqueued += 1;
      if (enqueued === pageSize) return enqueued;
    }
    if (rows.length < pageSize) break;
    // Active/delayed oldest jobs must not hide newer stale attempts.
    cursor = rows.at(-1);
  }
  return enqueued;
}

type SubmissionOutcome =
  | { result: "accepted"; orderId: string; responsePayload: unknown }
  | { result: "ambiguous" | "rejected"; errorCode: string; errorMessage: string };

async function recordSubmission(
  userId: string, tradeIntentId: string, attemptId: string, kind: ExecutionKind, outcome: SubmissionOutcome,
) {
  const execution = await db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-intent:${tradeIntentId}`);
    const current = await latestExecution(tx, userId, tradeIntentId);
    if (!current || current.attempt.id !== attemptId) {
      throw new TradePolicyError("Trade attempt lost a concurrent state transition", "execution_conflict");
    }
    const awaitingResult = (current.intent.status === "executing" && current.attempt.result === "pending") ||
      (current.intent.status === "submission_unknown" && current.attempt.result === "ambiguous");
    if (!awaitingResult) return current;

    const now = new Date();
    const accepted = outcome.result === "accepted";
    const localRejection = outcome.result === "rejected";
    const status = accepted ? (kind === "cancel" ? "cancel_pending" : "submitted") : localRejection ? "rejected" : "submission_unknown";
    const [attempt] = await tx.update(schema.executionAttempt).set(accepted ? {
      result: outcome.result, robinhoodOrderId: outcome.orderId, responsePayload: outcome.responsePayload,
      errorCode: null, errorMessage: null, resolvedAt: now,
    } : {
      result: outcome.result, errorCode: outcome.errorCode, errorMessage: outcome.errorMessage,
      resolvedAt: localRejection ? now : null,
    }).where(and(eq(schema.executionAttempt.id, attemptId), eq(schema.executionAttempt.result, current.attempt.result))).returning();
    const [intent] = await tx.update(schema.tradeIntent).set({
      status, updatedAt: now,
      ...(accepted ? { robinhoodOrderId: outcome.orderId, submissionResult: outcome.responsePayload } : {}),
    }).where(previewMatches(current.intent)).returning();
    if (!attempt || !intent) throw new TradePolicyError("Trade attempt lost a concurrent state transition", "execution_conflict");

    const reference = `execution-attempt:${attemptId}`;
    if (localRejection || (accepted && kind === "placement")) {
      await finishExternalReadMutation(tx, reference, "settled");
    } else if (outcome.result === "ambiguous" && current.attempt.result !== "ambiguous") {
      await finishExternalReadMutation(tx, reference, "ambiguous");
    }
    if (accepted || localRejection) {
      await tx.insert(schema.auditEvent).values({
        userId,
        actorType: accepted ? "agent" : "system",
        eventType: accepted ? "trade.submitted" : "trade.submission_rejected",
        entityType: "trade_intent",
        entityId: tradeIntentId,
        metadataRedacted: accepted ? { attemptId, robinhoodOrderId: outcome.orderId } : { attemptId, code: outcome.errorCode },
      });
    }
    if (!localRejection) {
      // Redis delivery is retried by outbox replay, not by repeating the broker mutation.
      await tx.insert(schema.outboxEvent).values({
        topic: outboxTopics.tradeOrderReconcileRequested,
        aggregateType: "trade_intent",
        aggregateId: tradeIntentId,
        payload: { userId, tradeIntentId, attemptId },
      });
    }
    return { intent, attempt };
  });
  return { ...execution, submitted: true as const, ambiguous: executionIsAmbiguous(execution) };
}

function submissionUncertain(error: unknown): SubmissionOutcome {
  return { result: "ambiguous", errorCode: "ambiguous_submission", errorMessage: error instanceof Error ? error.message : String(error) };
}

/**
 * Execute one approved intent. Exactly one placement call is attempted
 * (§11.4); ambiguous outcomes transition to submission_unknown and
 * reconciliation — never an automatic retry (§11.6).
 */
export async function executeApprovedTrade(
  userId: string, tradeIntentId: string, previewHash: string, session?: RobinhoodMcpSession, onAutomationExecution?: (tx: Tx) => Promise<void>,
) {
  const replay = await findExistingSubmission(userId, tradeIntentId, "placement", previewHash);
  if (replay) return replay;
  return withBrokerSession(userId, session, async (active) => {
    const account = await getAgenticAccount(userId, active);
    const { intent, attempt, created } = await beginExecutionAttempt(
      userId, tradeIntentId, "placement", previewHash, active.connection.id, account.account_number, onAutomationExecution,
    );
    if (!created) return existingSubmission({ intent, attempt });
    let placement;
    try {
      placement = await placeTradeIntent(userId, storedIntent(intent), intent.accountId, attempt.idempotencyKey, active);
    } catch (error) {
      // The brokerage adapter produces this exact rejection before invoking the remote place tool.
      if (error instanceof Error && error.name === "McpError" &&
          "code" in error && error.code === "mcp_tool_schema_invalid" &&
          "status" in error && error.status === 422) {
        await recordSubmission(userId, tradeIntentId, attempt.id, "placement", {
          result: "rejected", errorCode: "mcp_tool_schema_invalid", errorMessage: error.message,
        });
        throw error;
      }
      return recordSubmission(userId, tradeIntentId, attempt.id, "placement", submissionUncertain(error));
    }
    if (!placement.orderId) {
      return recordSubmission(userId, tradeIntentId, attempt.id, "placement",
        submissionUncertain("Robinhood placement returned without an order identifier"));
    }
    return recordSubmission(userId, tradeIntentId, attempt.id, "placement", {
      result: "accepted", orderId: placement.orderId, responsePayload: placement.raw,
    });
  });
}

// ---------------------------------------------------------------------------
// Reconciliation (§11.4, §11.6)
// ---------------------------------------------------------------------------
function resolvedReconciliation(state: string, intentStatus: IntentRow["status"], orderId: string | null) {
  return { resolved: true as const, state, intentStatus, orderId };
}

export async function reconcileExecutionAttempt(userId: string, tradeIntentId: string, attemptId: string) {
  const reference = `execution-attempt:${attemptId}`;
  const claim = await db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-intent:${tradeIntentId}`);
    const loaded = await latestExecution(tx, userId, tradeIntentId);
    if (!loaded) throw new TradePolicyError("Execution reconciliation target does not exist", "reconciliation_target_missing");
    if (loaded.attempt.id !== attemptId || (!isReconciliationStatus(loaded.intent.status) && !isTerminalTradeStatus(loaded.intent.status))) {
      return { kind: "obsolete" as const };
    }
    const { intent, attempt } = loaded;
    if (isTerminalTradeStatus(intent.status)) return { kind: "terminal" as const, intent };
    const cancel = cancellationPreview(intent);
    const request = attempt.requestPayload as { kind?: string; orderId?: string } | null;
    const isCancel = cancel?.kind === "cancel" || request?.kind === "cancel";
    const orderId = isCancel ? cancel?.orderId : attempt.robinhoodOrderId ?? intent.robinhoodOrderId;
    const [fence] = await tx.select({ connectionId: schema.externalReadMutation.connectionId, state: schema.externalReadMutation.state })
      .from(schema.externalReadMutation).where(eq(schema.externalReadMutation.operationReference, reference));
    const identityMissing = !intent.accountId || (isCancel ? !orderId : !orderId && !attempt.idempotencyKey) ||
      (request?.kind === "cancel" && request.orderId !== orderId) ||
      (intent.robinhoodOrderId && intent.robinhoodOrderId !== orderId) ||
      (attempt.robinhoodOrderId && attempt.robinhoodOrderId !== orderId);
    if (identityMissing || (fence && fence.connectionId !== intent.robinhoodConnectionId)) {
      const message = identityMissing ? "Execution reconciliation has no consistent durable brokerage identity" :
        "Execution fence belongs to a different brokerage connection";
      await tx.update(schema.executionAttempt).set({ errorCode: RECONCILIATION_IDENTITY_MISSING, errorMessage: message })
        .where(eq(schema.executionAttempt.id, attemptId));
      return { kind: "unrecoverable" as const, message };
    }
    // Claim a monotonic read generation before any remote I/O, so a timed-out
    // read cannot starve the sweep and a later generation supersedes this one.
    const now = Date.now();
    const readAt = new Date(Math.max(now, (intent.lastReconciledAt?.getTime() ?? 0) + 1));
    const interrupted = intent.status === "executing" && attempt.result === "pending" &&
      attempt.requestedAt.getTime() <= now - STALE_EXECUTION_MS;
    const status = interrupted ? "submission_unknown" : intent.status;
    if (interrupted) {
      await tx.update(schema.executionAttempt).set({
        result: "ambiguous", errorCode: "submission_interrupted",
        errorMessage: "Submission did not record a result; reconciling without retry",
      }).where(eq(schema.executionAttempt.id, attemptId));
      if (fence?.state === "open") await finishExternalReadMutation(tx, reference, "ambiguous");
    }
    await tx.update(schema.tradeIntent).set({
      lastReconciledAt: readAt,
      ...(interrupted ? { status, updatedAt: readAt } : {}),
    }).where(eq(schema.tradeIntent.id, tradeIntentId));
    return { kind: "read" as const, intent, refId: attempt.idempotencyKey, orderId, isCancel, status, readAt };
  });

  if (claim.kind === "obsolete") return { resolved: false as const, state: "obsolete" as const };
  if (claim.kind === "unrecoverable") throw new TradePolicyError(claim.message, RECONCILIATION_IDENTITY_MISSING);
  if (claim.kind === "terminal") return resolvedReconciliation(claim.intent.status, claim.intent.status, claim.intent.robinhoodOrderId);
  const { intent, orderId, isCancel } = claim;
  const outcome = await withBrokerSession(userId, undefined, async (session) => {
    if (session.connection.id !== intent.robinhoodConnectionId) {
      throw new TradePolicyError("Reconnect the original brokerage account to reconcile this operation", "robinhood_not_connected");
    }
    if ((await getAgenticAccount(userId, session)).account_number !== intent.accountId) {
      throw new TradePolicyError("Reconnect the original brokerage account to reconcile this operation", "broker_account_changed");
    }
    return reconcileBrokerOrder(userId, {
      assetClass: intent.assetClass, symbol: instrumentLabel(intent), refId: claim.refId, robinhoodOrderId: orderId ?? null,
    }, session);
  });
  if (!outcome.resolved || !outcome.orderId || (orderId && outcome.orderId !== orderId)) {
    return { resolved: false as const, state: "not_found" as const };
  }
  const observed = brokerStateToTradeStatus(outcome.state);
  if (isCancel && !isTerminalTradeStatus(observed)) {
    return { resolved: false as const, state: "cancel_not_terminal" as const };
  }

  return db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-intent:${tradeIntentId}`);
    const current = await latestExecution(tx, userId, tradeIntentId);
    if (!current) throw new TradePolicyError("Execution reconciliation target does not exist", "reconciliation_target_missing");
    if (current.attempt.id !== attemptId) return { resolved: false as const, state: "obsolete" as const };
    if (isTerminalTradeStatus(current.intent.status)) {
      return resolvedReconciliation(current.intent.status, current.intent.status, current.intent.robinhoodOrderId);
    }
    if (current.intent.status !== claim.status || current.intent.lastReconciledAt?.getTime() !== claim.readAt.getTime() ||
        (current.attempt.robinhoodOrderId && current.attempt.robinhoodOrderId !== outcome.orderId)) {
      return { resolved: false as const, state: "superseded" as const };
    }
    const status = observed === "reconciliation_required" && current.intent.status === "submitted" ? "submitted" : observed;
    const now = new Date();
    const result = status === "rejected" ? "rejected" : "accepted";
    if (current.attempt.result !== result || current.attempt.robinhoodOrderId !== outcome.orderId ||
        current.intent.robinhoodOrderId !== outcome.orderId || current.intent.status !== status) {
      await tx.update(schema.executionAttempt).set({
        result, robinhoodOrderId: outcome.orderId,
        responsePayload: current.attempt.responsePayload ?? { brokerState: outcome.state },
        resolvedAt: current.attempt.resolvedAt ?? now,
        errorCode: status === "rejected" ? `broker_${outcome.state}` : null,
        errorMessage: null,
      }).where(eq(schema.executionAttempt.id, attemptId));
      await tx.update(schema.tradeIntent).set({ status, robinhoodOrderId: outcome.orderId, updatedAt: now })
        .where(eq(schema.tradeIntent.id, tradeIntentId));
      await tx.insert(schema.auditEvent).values({
        userId,
        actorType: "worker",
        eventType: "trade.reconciled",
        entityType: "trade_intent",
        entityId: tradeIntentId,
        metadataRedacted: { attemptId, robinhoodOrderId: outcome.orderId, brokerState: outcome.state, intentStatus: status },
      });
    }
    const [fence] = await tx.select({ state: schema.externalReadMutation.state, connectionId: schema.externalReadMutation.connectionId })
      .from(schema.externalReadMutation).where(eq(schema.externalReadMutation.operationReference, reference));
    if (fence && fence.connectionId !== intent.robinhoodConnectionId) {
      throw new TradePolicyError("Execution fence belongs to a different brokerage connection", RECONCILIATION_IDENTITY_MISSING);
    }
    if (fence && fence.state !== "settled") await finishExternalReadMutation(tx, reference, "settled");
    return resolvedReconciliation(outcome.state, status, outcome.orderId);
  });
}

function brokerStateToTradeStatus(state: string): IntentRow["status"] {
  if (state === "filled") return "completed";
  if (isCancelableOrderState(state)) return "submitted";
  if (state === "cancelled" || state === "canceled") return "canceled";
  if (state === "rejected" || state === "failed") return "rejected";
  return "reconciliation_required";
}

// ---------------------------------------------------------------------------
// Cancellation (§11.7, §18, §19)
// ---------------------------------------------------------------------------

/**
 * Robinhood order states that can still be cancelled. Terminal/executed states
 * are never cancelable; the server revalidates against the CURRENT order
 * before an intent is persisted (§18.2).
 */
const CANCELABLE_ORDER_STATES: ReadonlySet<string> = new Set([
  "unconfirmed",
  "queued",
  "confirmed",
  "partially_filled",
  "partially-filled",
]);

function isCancelableOrderState(state: string): boolean {
  return CANCELABLE_ORDER_STATES.has(state.toLowerCase());
}

type CancelOrderObservation = {
  id: string;
  symbol: string;
  side: string;
  type: string;
  state: string;
  quantity: string | null;
  price: string | null;
  created_at: string | null;
};

/**
 * Reload the exact current order from Robinhood and verify it exists and is
 * cancelable. Returns the observed order data that becomes part of the
 * immutable cancellation intent (§18.2).
 */
async function revalidateRobinhoodOrder(
  userId: string,
  input: { orderId: string; assetClass: "equity" | "option" | "crypto"; symbol: string },
  session?: RobinhoodMcpSession,
): Promise<CancelOrderObservation> {
  const { getCryptoOrders, getEquityOrders, getOptionOrders } = await import("@robinhood-agent/robinhood");
  const orders =
    input.assetClass === "option"
      ? await getOptionOrders(userId, { symbol: input.symbol }, session)
      : input.assetClass === "crypto"
        ? await getCryptoOrders(userId, { symbol: input.symbol }, session)
        : await getEquityOrders(userId, { symbol: input.symbol }, session);
  const order = orders.find((candidate) => candidate.id === input.orderId);
  if (!order) {
    throw new TradePolicyError("The Robinhood order was not found and cannot be cancelled", "order_not_found");
  }
  if (!isCancelableOrderState(order.state)) {
    throw new TradePolicyError("This order is no longer cancelable", "order_not_cancelable");
  }
  return {
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    type: order.type,
    state: order.state,
    quantity: order.quantity ?? null,
    price: order.price ?? null,
    created_at: order.created_at ?? null,
  };
}

export async function createCancelIntent(
  userId: string,
  input: { orderId: string; assetClass: "equity" | "option" | "crypto"; symbol: string },
  source: TradeSource = "direct_ui",
  provenance: { runId?: string; conversationId?: string } = {},
  session?: RobinhoodMcpSession,
) {
  const { connectionId, accountId, observed } = await withBrokerSession(userId, session, async (active) => ({
    connectionId: active.connection.id,
    accountId: (await getAgenticAccount(userId, active)).account_number,
    observed: await revalidateRobinhoodOrder(userId, input, active),
  }));
  return db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-user:${userId}`);
    const policy = await currentPolicy(tx, userId);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + policy.confirmationTtlSeconds * 1000);
    const [created] = await tx
      .insert(schema.tradeIntent)
      .values({
        userId,
        robinhoodConnectionId: connectionId,
        source,
        ...(provenance.runId ? { runId: provenance.runId } : {}),
        ...(provenance.conversationId ? { conversationId: provenance.conversationId } : {}),
        assetClass: input.assetClass,
        status: "awaiting_approval",
        accountId,
        instrumentKey: input.orderId,
        symbol: observed.symbol.toUpperCase() || input.symbol.toUpperCase(),
        side: observed.side === "buy" ? "buy" : "sell",
        orderType:
          observed.type === "limit"
            ? "limit"
            : observed.type === "stop"
              ? "stop"
              : observed.type === "stop_limit"
                ? "stop_limit"
                : "market",
        quantity: observed.quantity,
        policyId: policy.userId,
        policyVersion: policy.enforcedVersion,
        policySnapshot: policySnapshot(policy),
        clientIdempotencyKey: makeClientIntentKey(),
        previewPayload: {
          kind: "cancel",
          orderId: input.orderId,
          assetClass: input.assetClass,
          symbol: observed.symbol,
          side: observed.side,
          orderType: observed.type,
          quantity: observed.quantity ?? null,
          observedState: observed.state,
          accountNumber: accountId,
          robinhoodConnectionId: connectionId,
        },
        previewHash: hashHex(input.orderId),
        previewedAt: now,
        previewExpiresAt: expiresAt,
      })
      .returning();
    if (!created) throw new Error("Unable to create cancellation intent");
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "agent",
      eventType: "trade.cancel_intent.created",
      entityType: "trade_intent",
      entityId: created.id,
      metadataRedacted: {
        orderId: input.orderId,
        assetClass: input.assetClass,
        symbol: observed.symbol,
        observedState: observed.state,
        source,
      },
    });
    await writeNotification(tx, userId, "cancel_approval");
    return created;
  });
}

/**
 * Application-owned cancellation proposal tool path (§18). The model supplies
 * only the exact Robinhood order id plus minimal identifiers; every
 * authoritative fact (existence, cancelability, observed order state, real
 * account number) is revalidated and captured server-side.
 */
export async function proposeCancelIntent(
  userId: string,
  input: { robinhoodOrderId: string; assetClass: "equity" | "option" | "crypto"; symbol?: string },
  provenance: { runId?: string; conversationId?: string } = {},
  session?: RobinhoodMcpSession,
) {
  if (!input.symbol || input.symbol.trim().length === 0) {
    throw new TradePolicyError("The order symbol is required to look up the order", "order_symbol_required");
  }
  const intent = await createCancelIntent(
    userId,
    {
      orderId: input.robinhoodOrderId,
      assetClass: input.assetClass,
      symbol: input.symbol.trim(),
    },
    "chat",
    provenance,
    session,
  );
  return {
    intentId: intent.id,
    status: intent.status,
    expiresAt: intent.previewExpiresAt?.toISOString() ?? null,
    message:
      "The cancellation is ready for the user's approval. It has not been submitted and Robinhood has not been contacted to cancel anything yet.",
  };
}

export async function executeApprovedCancel(userId: string, cancelIntentId: string, previewHash: string) {
  const replay = await findExistingSubmission(userId, cancelIntentId, "cancel", previewHash);
  if (replay) return replay;
  return withBrokerSession(userId, undefined, async (active) => {
    const account = await getAgenticAccount(userId, active);
    const { intent, attempt, created, orderId } = await beginExecutionAttempt(
      userId, cancelIntentId, "cancel", previewHash, active.connection.id, account.account_number,
    );
    if (!created) return existingSubmission({ intent, attempt });
    if (!orderId) throw new TradePolicyError("Cancellation intent is missing its bound order id", "cancel_missing_order");
    let result;
    try {
      result = await cancelOrderByAssetClass(userId, intent.assetClass, orderId, intent.accountId, active);
    } catch (error) {
      return recordSubmission(userId, cancelIntentId, attempt.id, "cancel", submissionUncertain(error));
    }
    return recordSubmission(userId, cancelIntentId, attempt.id, "cancel", {
      result: "accepted", orderId, responsePayload: result.raw,
    });
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
export async function listPendingApprovals(userId: string) {
  return db
    .select({
      id: schema.tradeIntent.id,
      symbol: schema.tradeIntent.symbol,
      side: schema.tradeIntent.side,
      assetClass: schema.tradeIntent.assetClass,
      orderType: schema.tradeIntent.orderType,
      status: schema.tradeIntent.status,
      previewExpiresAt: schema.tradeIntent.previewExpiresAt,
      createdAt: schema.tradeIntent.createdAt,
    })
    .from(schema.tradeIntent)
    .where(and(eq(schema.tradeIntent.userId, userId), eq(schema.tradeIntent.status, "awaiting_approval")))
    .orderBy(desc(schema.tradeIntent.createdAt));
}

function tradeReviewFields() {
  const approval = schema.tradeApproval;
  const canRetryApproval = and(
    eq(schema.tradeIntent.status, "approved"),
    gt(schema.tradeIntent.previewExpiresAt, sql`now()`),
    exists(db.select({ id: approval.id }).from(approval).where(and(
      eq(approval.tradeIntentId, schema.tradeIntent.id),
      eq(approval.userId, schema.tradeIntent.userId),
      eq(approval.status, "approved"),
      eq(approval.source, "user"),
      eq(approval.boundPreviewHash, schema.tradeIntent.previewHash),
      gt(approval.expiresAt, sql`now()`),
    ))),
  );
  return { ...getTableColumns(schema.tradeIntent), canRetryApproval: sql<boolean>`coalesce(${canRetryApproval}, false)` };
}

export async function listReviewableTradeIntents(userId: string) {
  const fields = tradeReviewFields();
  return db.select(fields).from(schema.tradeIntent)
    .where(and(
      eq(schema.tradeIntent.userId, userId),
      or(and(eq(schema.tradeIntent.status, "awaiting_approval"), gt(schema.tradeIntent.previewExpiresAt, sql`now()`)), fields.canRetryApproval),
    ))
    .orderBy(desc(schema.tradeIntent.createdAt)).limit(100);
}

export async function getTradeIntent(userId: string, tradeIntentId: string) {
  return db
    .select(tradeReviewFields())
    .from(schema.tradeIntent)
    .where(and(eq(schema.tradeIntent.id, tradeIntentId), eq(schema.tradeIntent.userId, userId)))
    .limit(1)
    .then((rows) => rows[0] ?? null);
}

export async function listTradeActivity(userId: string, limit = 100) {
  return db
    .select({
      id: schema.tradeIntent.id,
      symbol: schema.tradeIntent.symbol,
      assetClass: schema.tradeIntent.assetClass,
      side: schema.tradeIntent.side,
      quantity: schema.tradeIntent.quantity,
      notionalUsd: schema.tradeIntent.notionalUsd,
      orderType: schema.tradeIntent.orderType,
      limitPrice: schema.tradeIntent.limitPrice,
      status: schema.tradeIntent.status,
      source: schema.tradeIntent.source,
      robinhoodOrderId: schema.tradeIntent.robinhoodOrderId,
      previewedAt: schema.tradeIntent.previewedAt,
      createdAt: schema.tradeIntent.createdAt,
      updatedAt: schema.tradeIntent.updatedAt,
    })
    .from(schema.tradeIntent)
    .where(eq(schema.tradeIntent.userId, userId))
    .orderBy(desc(schema.tradeIntent.createdAt))
    .limit(Math.min(Math.max(limit, 1), 250));
}

export async function listOpenOrders(userId: string) {
  return db
    .select({
      id: schema.tradeIntent.id,
      symbol: schema.tradeIntent.symbol,
      assetClass: schema.tradeIntent.assetClass,
      side: schema.tradeIntent.side,
      quantity: schema.tradeIntent.quantity,
      notionalUsd: schema.tradeIntent.notionalUsd,
      orderType: schema.tradeIntent.orderType,
      limitPrice: schema.tradeIntent.limitPrice,
      status: schema.tradeIntent.status,
      source: schema.tradeIntent.source,
      robinhoodOrderId: schema.tradeIntent.robinhoodOrderId,
      previewedAt: schema.tradeIntent.previewedAt,
      createdAt: schema.tradeIntent.createdAt,
      updatedAt: schema.tradeIntent.updatedAt,
    })
    .from(schema.tradeIntent)
    .where(
      and(
        eq(schema.tradeIntent.userId, userId),
        inArray(schema.tradeIntent.status, ["submitted", "executing", "reconciliation_required", "submission_unknown"]),
      ),
    )
    .orderBy(desc(schema.tradeIntent.createdAt));
}

// ---------------------------------------------------------------------------
// Trading policy API (§11.2)
// ---------------------------------------------------------------------------
export const tradingPolicyUpdateSchema = z
  .object({
    mode: z.enum(["confirm_all", "autonomous_limited"]),
    equitiesEnabled: z.boolean(),
    optionsEnabled: z.boolean(),
    cryptoEnabled: z.boolean(),
    maxSingleOrderNotional: z.string().refine((value) => {
      try {
        return new Decimal(value).isPositive();
      } catch {
        return false;
      }
    }, "must be a positive decimal"),
    maxDailyPlacedNotional: z.string().refine((value) => {
      try {
        return new Decimal(value).isPositive();
      } catch {
        return false;
      }
    }, "must be a positive decimal"),
    maxOpenOrders: z.number().int().min(1).max(500).default(10),
    allowMarketOrders: z.boolean().default(true),
    confirmationTtlSeconds: z.number().int().min(60).max(3600).default(300),
    autonomousEquitiesEnabled: z.boolean().default(false),
    autonomousCryptoEnabled: z.boolean().default(false),
    riskAcknowledged: z.boolean().default(false),
    acknowledgementVersion: z.string().trim().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    const autonomous = value.autonomousEquitiesEnabled || value.autonomousCryptoEnabled;
    if (autonomous && value.mode !== "autonomous_limited") {
      ctx.addIssue({
        code: "custom",
        path: ["mode"],
        message: "autonomous asset classes require autonomous_limited mode",
      });
    }
    if (autonomous && !value.riskAcknowledged) {
      ctx.addIssue({
        code: "custom",
        path: ["riskAcknowledged"],
        message: "explicit risk acknowledgement is required for autonomous execution",
      });
    }
    if (autonomous && !value.acknowledgementVersion) {
      ctx.addIssue({
        code: "custom",
        path: ["acknowledgementVersion"],
        message: "acknowledgement version is required",
      });
    }
    try {
      if (new Decimal(value.maxDailyPlacedNotional).lt(value.maxSingleOrderNotional)) {
        ctx.addIssue({
          code: "custom",
          path: ["maxDailyPlacedNotional"],
          message: "daily limit cannot be lower than the per-order limit",
        });
      }
    } catch {
      /* individual fields report validation errors */
    }
  });
type TradingPolicyUpdate = z.infer<typeof tradingPolicyUpdateSchema>;

// Per-user trading-policy cache (in-process; the standalone web server is a
// single process). Policy changes rarely and is read on every preview and by
// the shell, so a short TTL avoids a transaction + SELECT per read. The cache
// is invalidated on update.
const tradingPolicyCache = new Map<string, { at: number; policy: PolicyRow }>();
const TRADING_POLICY_CACHE_TTL_MS = 30_000;

export async function getTradingPolicy(userId: string): Promise<PolicyRow> {
  const cached = tradingPolicyCache.get(userId);
  if (cached && Date.now() - cached.at < TRADING_POLICY_CACHE_TTL_MS) return cached.policy;
  const policy = await db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-user:${userId}`);
    return currentPolicy(tx, userId);
  });
  tradingPolicyCache.set(userId, { at: Date.now(), policy });
  return policy;
}

export async function updateTradingPolicy(
  userId: string,
  raw: TradingPolicyUpdate,
  input: { freshSessionCreatedAt: Date; ipHash: string; stepUpVerified: boolean },
): Promise<PolicyRow> {
  const parsed = tradingPolicyUpdateSchema.parse(raw);
  return db.transaction(async (tx) => {
    await advisoryLock(tx, `trade-user:${userId}`);
    const current = await currentPolicy(tx, userId);
    const increasingAuthority =
      (!current.autonomousEquitiesEnabled && parsed.autonomousEquitiesEnabled) ||
      (!current.autonomousCryptoEnabled && parsed.autonomousCryptoEnabled) ||
      (current.mode === "confirm_all" && parsed.mode === "autonomous_limited");
    if (increasingAuthority && !input.stepUpVerified) {
      throw new ApprovalRequired("Recent step-up authentication is required to increase autonomous authority");
    }
    const now = new Date();
    const autonomous = parsed.autonomousEquitiesEnabled || parsed.autonomousCryptoEnabled;
    const [updated] = await tx
      .update(schema.tradingPolicy)
      .set({
        mode: parsed.mode,
        equitiesEnabled: parsed.equitiesEnabled,
        optionsEnabled: parsed.optionsEnabled,
        cryptoEnabled: parsed.cryptoEnabled,
        maxSingleOrderNotional: new Decimal(parsed.maxSingleOrderNotional).toFixed(),
        maxDailyPlacedNotional: new Decimal(parsed.maxDailyPlacedNotional).toFixed(),
        maxOpenOrders: parsed.maxOpenOrders,
        allowMarketOrders: parsed.allowMarketOrders,
        confirmationTtlSeconds: parsed.confirmationTtlSeconds,
        autonomousEquitiesEnabled: parsed.autonomousEquitiesEnabled,
        autonomousCryptoEnabled: parsed.autonomousCryptoEnabled,
        autonomousDisclosureVersion: autonomous ? (parsed.acknowledgementVersion ?? null) : null,
        autonomousAcknowledgedAt: autonomous ? now : null,
        autonomousAcknowledgedIpHash: autonomous ? input.ipHash : null,
        enforcedVersion: current.enforcedVersion + 1,
        updatedAt: now,
      })
      .where(eq(schema.tradingPolicy.userId, userId))
      .returning();
    if (!updated) throw new Error("Unable to persist trading policy");
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "user",
      eventType: "trading_policy.updated",
      entityType: "trading_policy",
      entityId: userId,
      metadataRedacted: {
        priorVersion: current.enforcedVersion,
        newVersion: updated.enforcedVersion,
        mode: updated.mode,
        autonomousEquitiesEnabled: updated.autonomousEquitiesEnabled,
        autonomousCryptoEnabled: updated.autonomousCryptoEnabled,
        maxSingleOrderNotional: updated.maxSingleOrderNotional,
        maxDailyPlacedNotional: updated.maxDailyPlacedNotional,
        freshSessionCreatedAt: input.freshSessionCreatedAt.toISOString(),
        stepUpVerified: input.stepUpVerified,
      },
    });
    tradingPolicyCache.delete(userId);
    return updated;
  });
}
