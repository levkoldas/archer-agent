/**
 * Immutable proposal snapshots (§13, §37). Provider/build output is persisted
 * server-side and referenced by an opaque `proposalId`; the model receives
 * only the id plus a human-readable summary. The authoritative plan,
 * economics and policy facts are re-derived server-side from the snapshot —
 * the LLM never transports or annotates executable calldata.
 */
import { and, eq, sql } from "drizzle-orm";
import { getAddress } from "viem";
import { db, schema } from "@robinhood-agent/db";
import {
  planFromStorage,
  planToStorage,
  validateExecutionPlan,
  type ExecutionPlan,
} from "@robinhood-agent/chain/plans";
import {
  ChainProposalExpiredError,
  ChainProposalNotFoundError,
  ChainProposalWalletMismatchError,
} from "@robinhood-agent/chain/errors";
import { deriveActionFacts, type ActionFacts } from "./facts.js";
import type { ChainPolicyClass } from "./policy.js";

type ChainProposalRow = typeof schema.chainProposalSnapshot.$inferSelect;

export interface CreateChainProposalInput {
  chainId: number;
  actionClass: ChainPolicyClass;
  kind: string;
  provider: string;
  quoteId?: string;
  /** Full provider quote payload (immutable). */
  payload: unknown;
  /** Provider execution plan; null for informational/external results. */
  plan?: ExecutionPlan | null;
  slippageBps?: number;
  expiresAt?: Date;
  recipient?: string;
  /**
   * Normalized execution-wallet address the proposal is built for (§24). The
   * snapshot is bound to this wallet so a proposal quoted for wallet A can
   * never be consumed with wallet B.
   */
  executionWallet?: string;
  additional?: {
    inputToken?: string;
    inputMaximum?: string;
    outputToken?: string;
    outputMinimum?: string;
    spender?: string;
    allowanceChange?: string;
    bridgeDestinationChainId?: number;
  };
}

interface ResolvedChainProposal {
  id: string;
  userId: string;
  chainId: number;
  actionClass: ChainPolicyClass;
  kind: string;
  provider: string;
  quoteId?: string | null;
  payload: Record<string, unknown>;
  plan: ExecutionPlan | null;
  facts: ActionFacts;
  slippageBps?: number | null;
  expiresAt?: Date | null;
  recipient?: string | null;
  executionWallet?: string | null;
  additional: CreateChainProposalInput["additional"];
}

/**
 * Persist an immutable proposal snapshot and return the opaque proposal id.
 * Throws when the plan fails strict validation.
 */
export async function createChainProposal(
  userId: string,
  input: CreateChainProposalInput,
): Promise<{ proposalId: string; expiresAt: Date | null }> {
  if (input.plan) validateExecutionPlan(input.plan);
  const executionAccount = "";
  const facts = deriveActionFacts({
    chainId: input.chainId,
    actionClass: input.actionClass,
    kind: input.kind,
    executionAccount,
    plan: input.plan ?? null,
    payload: (input.payload ?? {}) as Record<string, unknown>,
    ...(input.slippageBps !== undefined && input.slippageBps !== null ? { slippageBps: input.slippageBps } : {}),
    ...(input.recipient ? { recipient: input.recipient } : {}),
    quote: { provider: input.provider, ...(input.quoteId ? { quoteId: input.quoteId } : {}), ...(input.expiresAt ? { expiresAt: input.expiresAt.toISOString() } : {}) },
    ...(input.additional ? { additional: input.additional } : {}),
  });
  const [created] = await db
    .insert(schema.chainProposalSnapshot)
    .values({
      userId,
      chainId: input.chainId,
      actionClass: input.actionClass,
      kind: input.kind,
      provider: input.provider,
      ...(input.quoteId ? { quoteId: input.quoteId } : {}),
      payload: input.payload,
      ...(input.plan ? { plan: planToStorage(input.plan) } : {}),
      facts,
      ...(input.slippageBps !== undefined && input.slippageBps !== null ? { slippageBps: input.slippageBps } : {}),
      ...(input.recipient ? { recipient: input.recipient } : {}),
      ...(input.executionWallet ? { executionWallet: input.executionWallet } : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      status: "active",
    })
    .returning();
  if (!created) throw new Error("Unable to persist chain proposal snapshot");
  return { proposalId: created.id, expiresAt: created.expiresAt };
}

function resolveProposalRow(row: ChainProposalRow): ResolvedChainProposal {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const plan = row.plan ? planFromStorage(row.plan) : null;
  const executionAccount = "";
  const facts = (row.facts as ActionFacts | null) ?? deriveActionFacts({
    chainId: row.chainId,
    actionClass: row.actionClass as ChainPolicyClass,
    kind: row.kind,
    executionAccount,
    plan,
    payload,
    ...(row.slippageBps !== undefined && row.slippageBps !== null ? { slippageBps: row.slippageBps } : {}),
    ...(row.recipient ? { recipient: row.recipient } : {}),
    quote: { provider: row.provider, ...(row.quoteId ? { quoteId: row.quoteId } : {}), ...(row.expiresAt ? { expiresAt: row.expiresAt.toISOString() } : {}) },
  });
  return {
    id: row.id,
    userId: row.userId,
    chainId: row.chainId,
    actionClass: row.actionClass as ChainPolicyClass,
    kind: row.kind,
    provider: row.provider,
    quoteId: row.quoteId,
    payload,
    plan,
    facts,
    slippageBps: row.slippageBps,
    expiresAt: row.expiresAt,
    recipient: row.recipient,
    executionWallet: row.executionWallet,
    additional: undefined,
  };
}

/**
 * Consume a proposal snapshot for an intent inside the caller's transaction.
 * Returns the resolved proposal; marks it consumed. When `expectedExecutionWallet`
 * is supplied and the snapshot is wallet-bound, consuming with a different
 * wallet is rejected (§24).
 */
export async function consumeChainProposal(
  tx: DbTx,
  userId: string,
  proposalId: string,
  intentId: string,
  expectedExecutionWallet?: string,
): Promise<ResolvedChainProposal> {
  const row = (
    await tx
      .select()
      .from(schema.chainProposalSnapshot)
      .where(and(eq(schema.chainProposalSnapshot.id, proposalId), eq(schema.chainProposalSnapshot.userId, userId)))
      .limit(1)
  )[0];
  if (!row) throw new ChainProposalNotFoundError();
  if (row.status !== "active") throw new ChainProposalNotFoundError("The proposal is no longer active");
  if (row.expiresAt && row.expiresAt <= new Date()) {
    throw new ChainProposalExpiredError();
  }
  if (
    expectedExecutionWallet &&
    row.executionWallet &&
    getAddress(row.executionWallet) !== getAddress(expectedExecutionWallet)
  ) {
    throw new ChainProposalWalletMismatchError();
  }
  const [updated] = await tx
    .update(schema.chainProposalSnapshot)
    .set({ status: "consumed", consumedByIntentId: intentId, consumedAt: new Date() })
    .where(and(eq(schema.chainProposalSnapshot.id, proposalId), eq(schema.chainProposalSnapshot.status, "active")))
    .returning();
  if (!updated) throw new ChainProposalNotFoundError("The proposal was already consumed");
  return resolveProposalRow(row);
}

/** Mark expired active proposals (low-frequency worker job). */
export async function expireChainProposals(): Promise<number> {
  const result = await db
    .update(schema.chainProposalSnapshot)
    .set({ status: "expired" })
    .where(and(eq(schema.chainProposalSnapshot.status, "active"), sql`expires_at <= now()`));
  return result.rowCount ?? 0;
}

type Db = typeof db;
type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export { and, eq, sql };
