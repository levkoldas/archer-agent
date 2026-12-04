import { and, asc, desc, eq, exists, gt, gte, inArray, isNull, lt, lte, notExists, sql, type SQL } from "drizzle-orm";
import { isToolUIPart, type LanguageModelUsage, type UIMessage } from "ai";
import {
  getQueue,
  jobNames,
  outboxTopics,
  queueNames,
  summarizeConversationJobId,
  type SummarizeConversationJob,
} from "@robinhood-agent/queue";
import { sha256Canonical } from "@robinhood-agent/trading";
import { reviewedRobinhoodMcpTools } from "@robinhood-agent/robinhood";
import type { McpToolRisk } from "@robinhood-agent/robinhood";
import type { ExternalToolRegistry } from "@robinhood-agent/mcp";
import { db, schema } from "@robinhood-agent/db";
import type { Transaction } from "@robinhood-agent/db";

type ConversationListItem = {
  id: string;
  title: string;
  updatedAt: string;
  createdAt: string;
};

export class ConversationError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "ARCHIVED" | "INVALID_MESSAGE" | "DUPLICATE_MESSAGE",
    message: string,
  ) {
    super(message);
    this.name = "ConversationError";
  }
}

/**
 * A new generation could not start because another fresh generation is
 * already live for the same conversation (§8). The conversation-level
 * generation lease serializes user-turn ordering across browser tabs.
 */
export class GenerationLeaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationLeaseError";
  }
}

/**
 * Grace period for a `running` generation before it is treated as stale
 * (§8.2). Chat routes have `maxDuration = 120s`; five minutes is safely above
 * normal request duration so a live stream is never falsely reclaimed, while a
 * crashed process that left a `running` run behind does not brick the
 * conversation.
 */
const GENERATION_LEASE_GRACE_MS = 5 * 60_000;

// Keep recent turns verbatim, especially a quote/proposal followed by a short
// confirmation. Summarize only an older prefix, with bounded work per job.
const RECENT_EXACT_MESSAGES = 12;
const SUMMARY_BATCH_THRESHOLD = 12;
const SUMMARY_BATCH_LIMIT = 24;
const SUMMARY_EXCERPT_LIMIT = 1_024;

function textParts(parts: readonly unknown[]): Array<{ type: "text"; text: string }> {
  return parts.flatMap((part) => {
    if (!part || typeof part !== "object") return [];
    const record = part as Record<string, unknown>;
    if (record["type"] !== "text" || typeof record["text"] !== "string") return [];
    const text = record["text"].trim();
    return text ? [{ type: "text" as const, text }] : [];
  });
}

function textFromParts(parts: readonly unknown[]): string {
  return textParts(parts)
    .map((part) => part.text)
    .join("\n")
    .trim();
}

const titleGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function conversationTitle(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "New conversation";
  if (normalized.length <= 72) return normalized;
  const cut = titleGraphemes.segment(normalized).containing(69)!.index;
  return `${normalized.slice(0, cut).trimEnd()}…`;
}

/**
 * JSON-safe deep copy for persistence. `structuredClone` is several times
 * faster than a JSON.stringify/parse round trip and preserves the same shape
 * for plain JSON data (AI SDK message parts, tool inputs/outputs). Values that
 * cannot be cloned (functions, symbols) fall back to the same sentinel the
 * previous JSON round trip produced.
 */
function jsonSafe(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    return structuredClone(value);
  } catch {
    return { persistenceError: "non_serializable_value" };
  }
}

type ConversationChannel = "web_chat" | "a2a_inbound" | "a2a_outbound_result";

export async function createConversation(
  userId: string,
  channel: ConversationChannel = "web_chat",
  client: Pick<Transaction, "insert"> = db,
): Promise<ConversationListItem> {
  const [record] = await client.insert(schema.conversation).values({ userId, channel, title: "New conversation" }).returning();
  if (!record) throw new Error("Unable to create conversation");
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export async function listConversations(userId: string, limit = 50): Promise<ConversationListItem[]> {
  const records = await db
    .select({
      id: schema.conversation.id,
      title: schema.conversation.title,
      createdAt: schema.conversation.createdAt,
      updatedAt: schema.conversation.updatedAt,
    })
    .from(schema.conversation)
    .where(and(eq(schema.conversation.userId, userId), isNull(schema.conversation.archivedAt)))
    .orderBy(desc(schema.conversation.updatedAt), desc(schema.conversation.id))
    .limit(Math.max(1, Math.min(limit, 100)));
  return records.map((record) => ({
    id: record.id,
    title: record.title,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }));
}

export async function requireConversation(userId: string, conversationId: string) {
  return readConversation(db, userId, conversationId);
}

async function readConversation(executor: Pick<Transaction, "select">, userId: string, conversationId: string) {
  const [record] = await executor
    .select()
    .from(schema.conversation)
    .where(and(eq(schema.conversation.id, conversationId), eq(schema.conversation.userId, userId)))
    .limit(1);
  if (!record) throw new ConversationError("NOT_FOUND", "Conversation was not found");
  if (record.archivedAt) throw new ConversationError("ARCHIVED", "Conversation is archived");
  return record;
}

export async function archiveConversation(userId: string, conversationId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockConversation(tx, conversationId);
    await readConversation(tx, userId, conversationId);
    const now = new Date();
    await tx
      .update(schema.conversation)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(schema.conversation.id, conversationId));
  });
}

export async function renameConversation(userId: string, conversationId: string, title: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockConversation(tx, conversationId);
    await readConversation(tx, userId, conversationId);
    await tx
      .update(schema.conversation)
      .set({ title, updatedAt: new Date() })
      .where(eq(schema.conversation.id, conversationId));
  });
}

async function lockConversation(tx: Transaction, conversationId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended((${conversationId}::uuid)::text, 0))`);
}

async function nextSequence(tx: Transaction, conversationId: string): Promise<number> {
  const [row] = await tx
    .select({ next: sql<number>`coalesce(max(${schema.message.sequence}), 0) + 1` })
    .from(schema.message)
    .where(eq(schema.message.conversationId, conversationId));
  return Number(row?.next ?? 1);
}

const chatMessageSelection = {
  providerMessageId: schema.message.providerMessageId,
  role: schema.message.role,
  parts: schema.message.parts,
  sequence: schema.message.sequence,
  createdAt: schema.message.createdAt,
  runId: schema.message.runId,
};

function chatMessageScope(userId: string, conversationId: string) {
  return and(
    eq(schema.message.conversationId, conversationId),
    eq(schema.message.userId, userId),
    inArray(schema.message.role, ["user", "assistant"]),
  );
}

const conversationSnapshot = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

/** Load a latest/older window or a forward delta, always in chronological order. */
export async function loadConversationMessagePage(
  userId: string,
  conversationId: string,
  input: { limit: number; before?: number; after?: number },
) {
  return db.transaction(async (tx) => {
    await readConversation(tx, userId, conversationId);
    const scope = chatMessageScope(userId, conversationId);
    const { before, after, limit } = input;
    const forward = after !== undefined;
    // Validate the anchor in the page's own snapshot, in either direction.
    // A branch rewrite may have deleted it; only forward cursor 0 is an
    // out-of-band anchor (the beginning of the conversation).
    const anchor = before ?? (after === 0 ? undefined : after);
    const rows = await tx
      .select(chatMessageSelection)
      .from(schema.message)
      .where(and(
        scope,
        forward ? gte(schema.message.sequence, after)
          : before === undefined ? undefined : lte(schema.message.sequence, before),
      ))
      .orderBy(forward ? asc(schema.message.sequence) : desc(schema.message.sequence))
      .limit(limit + (anchor === undefined ? 1 : 2));
    if (anchor !== undefined && rows.shift()?.sequence !== anchor) return null;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    if (!forward) rows.reverse();
    const first = rows[0];
    const last = rows.at(-1);
    return {
      items: rows.map((row) => ({
        id: row.providerMessageId ?? `seq-${row.sequence}`,
        role: row.role as "user" | "assistant",
        parts: row.parts as UIMessage["parts"],
        sequence: row.sequence,
        createdAt: row.createdAt.toISOString(),
        runId: row.runId,
      })),
      hasMore,
      prevCursor: first ? String(first.sequence) : null,
      newestSequence: last?.sequence ?? null,
      ...(forward ? { nextCursor: hasMore && last ? String(last.sequence) : null } : {}),
    };
  }, conversationSnapshot);
}

type CreateRunInput = {
  providerId: string;
  modelId: string;
  providerConfigVersion?: string;
  modelPinned?: boolean;
};

export type GenerationRun = typeof schema.agentRun.$inferSelect & { conversationId: string; startedAt: Date };

/**
 * Enforce the single-generation lease for a conversation inside the caller's
 * transaction (the conversation advisory lock is already held). A fresh
 * `running` run blocks a new generation; a stale `running` run (past the grace
 * threshold — e.g. a server process died mid-stream) is marked failed so the
 * conversation is never bricked (§8.1, §8.2).
 */
async function enforceGenerationLease(tx: Transaction, userId: string, conversationId: string): Promise<void> {
  const cutoff = new Date(Date.now() - GENERATION_LEASE_GRACE_MS);
  const live = await tx
    .select({
      id: schema.agentRun.id,
      startedAt: schema.agentRun.startedAt,
      createdAt: schema.agentRun.createdAt,
      taskOwned: exists(tx.select({ id: schema.a2aTask.id }).from(schema.a2aTask).where(and(
        eq(schema.a2aTask.conversationId, conversationId),
        eq(schema.a2aTask.agentRunId, schema.agentRun.id),
        isNull(schema.a2aTask.terminalAt),
      ))),
    })
    .from(schema.agentRun)
    .where(
      and(
        eq(schema.agentRun.conversationId, conversationId),
        eq(schema.agentRun.userId, userId),
        eq(schema.agentRun.status, "running"),
      ),
    );
  for (const run of live) {
    const started = run.startedAt ?? run.createdAt;
    if (run.taskOwned || started > cutoff) {
      throw new GenerationLeaseError(
        "This conversation is already generating a response in another tab. Wait for it to finish before sending another message.",
      );
    }
    // Stale lease: the process that owned this generation is gone. Reclaim the
    // conversation by marking the run failed so a new generation can start.
    await tx
      .update(schema.agentRun)
      .set({
        status: "failed",
        errorCode: "stale_generation_lease",
        errorSummary: "The generation lease was reclaimed after the owning process stopped responding",
        completedAt: new Date(),
      })
      .where(and(eq(schema.agentRun.id, run.id), eq(schema.agentRun.status, "running")));
  }
}

type PreparedUserMessage = {
  parts: Array<{ type: "text"; text: string }>;
  plainText: string;
  providerMessageId: string;
};

function prepareUserMessage(incoming: UIMessage): PreparedUserMessage {
  if (incoming.role !== "user" || !incoming.id || incoming.id.length > 200 || !Array.isArray(incoming.parts)) {
    throw new ConversationError("INVALID_MESSAGE", "A valid user message is required");
  }
  const parts = textParts(incoming.parts);
  const plainText = parts.map((part) => part.text).join("\n");
  if (!plainText) throw new ConversationError("INVALID_MESSAGE", "User message must contain text");
  return { parts, plainText, providerMessageId: incoming.id };
}

async function writeUserTurn(
  tx: Transaction,
  conversation: typeof schema.conversation.$inferSelect,
  message: PreparedUserMessage,
  replaceFromMessageId: string | undefined,
) {
  const { id: conversationId, userId } = conversation;
  const scope = and(eq(schema.message.conversationId, conversationId), eq(schema.message.userId, userId));
  // Allocate before deleting any rows. Cursors from the old branch can never
  // accidentally identify an unrelated replacement message.
  const sequence = await nextSequence(tx, conversationId);
  let rename = sequence === 1 && conversation.title === "New conversation";
  let resetSummary = false;
  if (replaceFromMessageId !== undefined) {
    const target = tx
      .select({ sequence: schema.message.sequence, plainText: schema.message.plainText })
      .from(schema.message)
      .where(and(scope, eq(schema.message.role, "user"), eq(schema.message.providerMessageId, replaceFromMessageId)))
      .as("target_message");
    const [edited] = await tx
      .select({
        sequence: target.sequence,
        plainText: target.plainText,
        first: notExists(tx.select({ id: schema.message.id }).from(schema.message)
          .where(and(scope, lt(schema.message.sequence, target.sequence)))).mapWith(Boolean),
        duplicate: exists(tx.select({ id: schema.message.id }).from(schema.message)
          .where(and(scope, eq(schema.message.providerMessageId, message.providerMessageId)))).mapWith(Boolean),
      })
      .from(target);
    if (!edited) throw new ConversationError("INVALID_MESSAGE", "The edited message no longer exists");
    if (edited.duplicate) throw new ConversationError("DUPLICATE_MESSAGE", "This message was already submitted");
    rename = edited.first && conversation.title === conversationTitle(edited.plainText ?? "");
    resetSummary = edited.sequence <= conversation.summaryThroughSequence;
    await tx.delete(schema.message).where(and(scope, gte(schema.message.sequence, edited.sequence)));
  }

  const [inserted] = await tx
    .insert(schema.message)
    .values({ conversationId, userId, role: "user", sequence, ...message })
    .onConflictDoNothing({ target: [schema.message.conversationId, schema.message.providerMessageId] })
    .returning({ id: schema.message.id });
  if (!inserted) throw new ConversationError("DUPLICATE_MESSAGE", "This message was already submitted");
  const now = new Date();
  await tx
    .update(schema.conversation)
    .set({
      ...(rename ? { title: conversationTitle(message.plainText) } : {}),
      ...(resetSummary ? { summaryText: null, summaryThroughSequence: 0 } : {}),
      lastMessageAt: now,
      updatedAt: now,
    })
    .where(eq(schema.conversation.id, conversationId));
}

export async function persistIncomingUserMessage(
  userId: string,
  conversationId: string,
  incoming: UIMessage,
  options: { replaceFromMessageId?: string; createRun?: CreateRunInput; generationLease?: true; abortSignal?: AbortSignal } = {},
  client?: Transaction,
): Promise<{ run?: GenerationRun }> {
  const message = prepareUserMessage(incoming);
  const write = async (tx: Transaction): Promise<{ run?: GenerationRun }> => {
    await lockConversation(tx, conversationId);
    options.abortSignal?.throwIfAborted();
    const conversation = await readConversation(tx, userId, conversationId);
    if (options.generationLease) await enforceGenerationLease(tx, userId, conversationId);
    let run: GenerationRun | undefined;
    if (options.createRun) {
      const startedAt = new Date();
      const [created] = await tx
        .insert(schema.agentRun)
        .values({ userId, conversationId, status: "running", startedAt, createdAt: startedAt, ...options.createRun })
        .returning();
      if (!created) throw new Error("Unable to create agent run");
      run = { ...created, conversationId, startedAt };
    }
    await writeUserTurn(tx, conversation, message, options.replaceFromMessageId);
    options.abortSignal?.throwIfAborted();
    return run ? { run } : {};
  };
  return client ? write(client) : db.transaction(write);
}

/** Claim the exact prior attempt and persist the continuation in one transaction. */
export async function claimResumeGeneration(input: {
  userId: string;
  conversationId: string;
  runId: string;
  expectedStatus: "completed" | "awaiting_approval";
  expectedStartedAt: Date | null;
  incoming: UIMessage;
  abortSignal: AbortSignal;
}): Promise<GenerationRun | null> {
  const { userId, conversationId, runId } = input;
  const message = prepareUserMessage(input.incoming);
  return db.transaction(async (tx) => {
    await lockConversation(tx, conversationId);
    input.abortSignal.throwIfAborted();
    const conversation = await readConversation(tx, userId, conversationId);
    await enforceGenerationLease(tx, userId, conversationId);
    const [head] = await tx
      .select({ role: schema.message.role, runId: schema.message.runId })
      .from(schema.message)
      .where(chatMessageScope(userId, conversationId))
      .orderBy(desc(schema.message.sequence))
      .limit(1);
    if (head?.role !== "assistant" || head.runId !== runId) return null;
    const startedAt = new Date(Math.max(Date.now(), (input.expectedStartedAt?.getTime() ?? 0) + 1));
    const [claimed] = await tx
      .update(schema.agentRun)
      .set({ status: "running", startedAt, completedAt: null, errorCode: null, errorSummary: null })
      .where(and(
        eq(schema.agentRun.id, runId),
        eq(schema.agentRun.userId, userId),
        eq(schema.agentRun.conversationId, conversationId),
        eq(schema.agentRun.modelPinned, true),
        eq(schema.agentRun.status, input.expectedStatus),
        input.expectedStartedAt === null ? isNull(schema.agentRun.startedAt)
          : eq(schema.agentRun.startedAt, input.expectedStartedAt),
      ))
      .returning();
    if (!claimed) return null;
    await writeUserTurn(tx, conversation, message, undefined);
    input.abortSignal.throwIfAborted();
    return { ...claimed, conversationId, startedAt };
  });
}

type AssistantMessageInput = {
  userId: string;
  conversationId: string;
  message: UIMessage;
  providerId?: string;
  modelId?: string;
  runId?: string;
};

export async function persistAssistantMessage(input: AssistantMessageInput, tx: Transaction): Promise<boolean> {
  await lockConversation(tx, input.conversationId);
  return writeAssistantMessage(tx, input);
}

async function writeAssistantMessage(tx: Transaction, input: AssistantMessageInput): Promise<boolean> {
  if (input.message.role !== "assistant" || !Array.isArray(input.message.parts)) {
    throw new ConversationError("INVALID_MESSAGE", "A valid assistant message is required");
  }
  if (!input.message.id || input.message.id.length > 200) {
    // Treat a missing response id as a hard persistence failure rather than a
    // successful no-op. AI SDK UI streams can render without a server-side id
    // unless generateMessageId is configured, which previously made every LLM
    // reply ephemeral while the corresponding user message remained durable.
    throw new ConversationError("INVALID_MESSAGE", "Assistant message must have a durable message id");
  }
  // Model reasoning is intentionally ephemeral. It is hidden in the UI and
  // should not become durable conversation data merely because the provider
  // emitted a reasoning part in the stream.
  const persistedParts = input.message.parts.filter((part) => part.type !== "reasoning");
  // Keep step boundaries with a real reply, but not an empty turn that was
  // stopped before the stream produced any content.
  if (!persistedParts.some((part) => part.type !== "step-start")) return false;
  const plainText = textFromParts(persistedParts) || null;
  const sequence = await nextSequence(tx, input.conversationId);
  const [inserted] = await tx
    .insert(schema.message)
    .values({
      conversationId: input.conversationId,
      userId: input.userId,
      role: "assistant",
      sequence,
      parts: persistedParts,
      plainText,
      providerId: input.providerId ?? null,
      modelId: input.modelId ?? null,
      runId: input.runId ?? null,
      providerMessageId: input.message.id,
    })
    .onConflictDoNothing({ target: [schema.message.conversationId, schema.message.providerMessageId] })
    .returning({ id: schema.message.id });
  if (!inserted) return false;
  const now = new Date();
  await tx
    .update(schema.conversation)
    .set({ lastMessageAt: now, updatedAt: now })
    .where(eq(schema.conversation.id, input.conversationId));
  return true;
}

type GenerationCompletion =
  | { status: "aborted" | "awaiting_approval" | "completed" }
  | { status: "failed"; errorCode: string; errorSummary: string };

export type GenerationTelemetry = {
  usage: LanguageModelUsage;
  steps: readonly unknown[];
  latencyMs: number;
  externalTools: ExternalToolRegistry;
};

/** Finish only the current attempt, atomically with its assistant answer and usage. */
export async function finalizeGeneration(
  run: GenerationRun,
  completion: GenerationCompletion,
  message?: UIMessage,
  telemetry?: GenerationTelemetry,
): Promise<boolean | null> {
  const { id, userId, conversationId, startedAt, providerId, modelId } = run;
  return db.transaction(async (tx) => {
    await lockConversation(tx, conversationId);
    const [updated] = await tx
      .update(schema.agentRun)
      .set({
        ...completion,
        completedAt: new Date(),
        ...(telemetry && accumulatedUsage(telemetry)),
      })
      .where(and(
        eq(schema.agentRun.id, id),
        eq(schema.agentRun.status, "running"),
        eq(schema.agentRun.startedAt, startedAt),
      ))
      .returning({ id: schema.agentRun.id });
    if (!updated) return null;
    if (telemetry) await persistAgentSteps(tx, run, telemetry);
    if (!message?.parts.length) return false;
    const persisted = await writeAssistantMessage(tx, { userId, conversationId, providerId, modelId, message, runId: id });
    if (persisted && (completion.status === "completed" || completion.status === "awaiting_approval")) {
      await requestConversationSummary(tx, userId, conversationId);
    }
    return persisted;
  });
}

// ---------------------------------------------------------------------------
// Summaries (§8.5)
// ---------------------------------------------------------------------------
export async function loadConversationSummaryBatch(userId: string, conversationId: string) {
  return db.transaction(async (tx) => {
    const [conversation] = await tx
      .select({
        summaryText: schema.conversation.summaryText,
        through: schema.conversation.summaryThroughSequence,
      })
      .from(schema.conversation)
      .where(and(
        eq(schema.conversation.id, conversationId),
        eq(schema.conversation.userId, userId),
        isNull(schema.conversation.archivedAt),
      ));
    if (!conversation) return null;
    const [recent] = await tx.select({ sequence: schema.message.sequence })
      .from(schema.message)
      .where(and(chatMessageScope(userId, conversationId), gt(schema.message.sequence, conversation.through)))
      .orderBy(desc(schema.message.sequence))
      .limit(1).offset(RECENT_EXACT_MESSAGES - 1);
    if (!recent) return null;
    const rows = await tx
      .select({
        id: schema.message.id,
        role: schema.message.role,
        sequence: schema.message.sequence,
        plainText: sql<string | null>`case when char_length(${schema.message.plainText}) > ${SUMMARY_EXCERPT_LIMIT}
          then left(${schema.message.plainText}, ${SUMMARY_EXCERPT_LIMIT}) || ' …[excerpt]'
          else ${schema.message.plainText} end`,
        assistantParts: sql<UIMessage["parts"] | null>`case when ${schema.message.role} = 'assistant' then ${schema.message.parts} end`,
      })
      .from(schema.message)
      .where(and(
        chatMessageScope(userId, conversationId),
        gt(schema.message.sequence, conversation.through),
        lte(schema.message.sequence, recent.sequence),
      ))
      .orderBy(asc(schema.message.sequence))
      .limit(SUMMARY_BATCH_LIMIT + 1);
    // The sentinel is either the first retained message or the first beyond
    // this batch. If it is an answer, keep its preceding user turn too.
    const next = rows.pop();
    if (next?.role === "assistant" && rows.at(-1)?.role === "user") rows.pop();
    const last = rows.at(-1);
    if (!last || rows.length < SUMMARY_BATCH_THRESHOLD) return null;
    return { ...conversation, rows, last };
  }, conversationSnapshot);
}

/**
 * Publish only if both the prior cursor and the last summarized message are
 * still current. Checking the cursor alone misses edits when it is already 0.
 */
export async function setConversationSummaryIfCursorMatches(
  userId: string,
  conversationId: string,
  summaryText: string | null,
  lastMessage: { id: string; sequence: number },
  expectedThroughSequence: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockConversation(tx, conversationId);
    const [updated] = await tx
      .update(schema.conversation)
      .set({ summaryText, summaryThroughSequence: lastMessage.sequence })
      .where(and(
        eq(schema.conversation.id, conversationId),
        eq(schema.conversation.userId, userId),
        isNull(schema.conversation.archivedAt),
        eq(schema.conversation.summaryThroughSequence, expectedThroughSequence),
        exists(tx.select({ id: schema.message.id }).from(schema.message).where(and(
          chatMessageScope(userId, conversationId),
          eq(schema.message.id, lastMessage.id),
          eq(schema.message.sequence, lastMessage.sequence),
        ))),
      ))
      .returning({ id: schema.conversation.id });
    if (!updated) return false;
    await requestConversationSummary(tx, userId, conversationId);
    return true;
  });
}

async function summaryQueuePosition(executor: Transaction | typeof db, userId: string, conversationId: string) {
  const required = RECENT_EXACT_MESSAGES + SUMMARY_BATCH_THRESHOLD;
  const result = await executor.execute<{ through: string; newest: string }>(sql`
    select c.summary_through_sequence as through, backlog.newest
    from conversations c
    cross join lateral (
      select max(recent.sequence) as newest
      from (
        select m.sequence from messages m
        where m.conversation_id = c.id and m.user_id = c.user_id
          and m.sequence > c.summary_through_sequence and m.role in ('user', 'assistant')
        order by m.sequence desc limit ${required}
      ) recent
      having count(*) = ${required}
    ) backlog
    where c.id = ${conversationId} and c.user_id = ${userId} and c.archived_at is null
  `);
  return result.rows[0];
}

async function requestConversationSummary(tx: Transaction, userId: string, conversationId: string): Promise<void> {
  if (!await summaryQueuePosition(tx, userId, conversationId)) return;
  const payload: SummarizeConversationJob = { userId, conversationId };
  await tx.insert(schema.outboxEvent).values({
    topic: outboxTopics.conversationSummaryRequested,
    aggregateType: "conversation",
    aggregateId: conversationId,
    payload,
  });
}

/** Retained jobs for an older cursor or rewritten branch do not block new work. */
export async function enqueueConversationSummary(userId: string, conversationId: string): Promise<void> {
  const row = await summaryQueuePosition(db, userId, conversationId);
  if (!row) return;
  const payload: SummarizeConversationJob = { userId, conversationId };
  await getQueue(queueNames.conversationSummary).add(jobNames.summarizeConversation, payload, {
    jobId: summarizeConversationJobId(conversationId, row.through, row.newest),
    attempts: 3,
    backoff: { type: "exponential", delay: 15_000 },
  });
}

/** Load the latest bounded, unsummarized chat history and its matching summary. */
export async function loadConversationContext(
  userId: string,
  conversationId: string,
  limit = 200,
): Promise<{ messages: UIMessage[]; summaryText: string | null }> {
  return db.transaction(async (tx) => {
    const conversation = await readConversation(tx, userId, conversationId);
    const summaryText = conversation.summaryThroughSequence > 0 ? conversation.summaryText : null;
    const rows = await tx
      .select({ providerMessageId: schema.message.providerMessageId, role: schema.message.role, parts: schema.message.parts, sequence: schema.message.sequence })
      .from(schema.message)
      .where(and(
        chatMessageScope(userId, conversationId),
        gt(schema.message.sequence, conversation.summaryThroughSequence),
      ))
      .orderBy(desc(schema.message.sequence))
      .limit(Math.max(1, Math.min(limit, 500)));
    const messages: UIMessage[] = [];
    for (const row of rows.reverse()) {
      const parts = row.parts as UIMessage["parts"];
      // Incomplete tool calls from a stopped turn are durable UI history, not
      // model input. The SDK validates their schemas before dropping them, so
      // a later turn would otherwise fail if that tool is no longer exposed.
      const modelParts = row.role === "assistant" ? parts.filter((part) =>
        !isToolUIPart(part) || part.state === "output-error" || part.state === "output-denied" ||
        (part.state === "output-available" && part.preliminary !== true),
      ) : parts;
      if (modelParts.length) {
        messages.push({ id: row.providerMessageId ?? `seq-${row.sequence}`, role: row.role as "user" | "assistant", parts: modelParts });
      }
    }
    return { messages, summaryText };
  }, conversationSnapshot);
}

/** Full-text search over conversation titles and summaries (§14.5). */
export async function searchConversations(userId: string, query: string, limit = 20) {
  // The tsvector arm filters on the STORED `search_document` column (GIN
  // indexed) instead of recomputing to_tsvector per row, so the planner can
  // use the index. The ILIKE arms remain for prefix-style matches; title has
  // a trgm GIN index. User `%`/`_` are escaped so they cannot act as
  // wildcards, and the ILIKE arms (which cannot use the trgm indexes below
  // three characters) are skipped for very short queries.
  const escaped = query.replace(/[\\%_]/g, (m) => `\\${m}`);
  const arms: SQL[] = [];
  if (query.length >= 3) {
    arms.push(sql`title ILIKE ${`%${escaped}%`}`);
    arms.push(sql`summary_text ILIKE ${`%${escaped}%`}`);
  }
  arms.push(sql`search_document @@ plainto_tsquery('english', ${query})`);
  const rows = await db
    .select({
      id: schema.conversation.id,
      title: schema.conversation.title,
      summaryText: schema.conversation.summaryText,
      createdAt: schema.conversation.createdAt,
      updatedAt: schema.conversation.updatedAt,
    })
    .from(schema.conversation)
    .where(and(
      eq(schema.conversation.userId, userId),
      isNull(schema.conversation.archivedAt),
      sql`(${sql.join(arms, sql` or `)})`,
    ))
    .orderBy(desc(schema.conversation.updatedAt), desc(schema.conversation.id))
    .limit(Math.max(1, Math.min(limit, 100)));
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

// ---------------------------------------------------------------------------
// Telemetry (§14.4)
// ---------------------------------------------------------------------------
type UnknownRecord = Record<string, unknown>;
function record(value: unknown): UnknownRecord | undefined {
  return value && typeof value === "object" ? (value as UnknownRecord) : undefined;
}
function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}
function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function toolRisk(name: string): McpToolRisk {
  if (name === "proposeTradeIntent" || name === "proposeCancelIntent") return "preview";
  if (name === "brokerageConnectionStatus" || name === "listPendingApprovals") return "read";
  return reviewedRobinhoodMcpTools[name]?.risk ?? "blocked";
}

function accumulatedUsage({ usage, latencyMs }: GenerationTelemetry) {
  return {
    inputTokens: sql<number>`coalesce(${schema.agentRun.inputTokens}, 0) + ${numberValue(usage.inputTokens)}`,
    outputTokens: sql<number>`coalesce(${schema.agentRun.outputTokens}, 0) + ${numberValue(usage.outputTokens)}`,
    reasoningTokens: sql<number>`coalesce(${schema.agentRun.reasoningTokens}, 0) + ${numberValue(usage.outputTokenDetails.reasoningTokens)}`,
    cachedInputTokens: sql<number>`coalesce(${schema.agentRun.cachedInputTokens}, 0) + ${numberValue(usage.inputTokenDetails.cacheReadTokens)}`,
    latencyMs: sql<number>`coalesce(${schema.agentRun.latencyMs}, 0) + ${latencyMs}`,
  };
}

async function persistAgentSteps(
  tx: Transaction,
  { id: runId, userId }: GenerationRun,
  { steps, externalTools }: GenerationTelemetry,
): Promise<void> {
  if (steps.length > 0) {
    const [lastStoredStep] = await tx
      .select({ stepIndex: schema.agentStep.stepIndex })
      .from(schema.agentStep)
      .where(eq(schema.agentStep.runId, runId))
      .orderBy(desc(schema.agentStep.stepIndex))
      .limit(1);
    const stepIndexOffset = (lastStoredStep?.stepIndex ?? -1) + 1;

    // Step and tool-call rows are collected across every step and persisted
    // in two multi-row inserts: a 16-step run with dozens of tool calls
    // previously issued one INSERT per step and one per tool call, each
    // serialized against the same transaction. Batching cuts that to two
    // round trips total.
    const stepRows: Array<typeof schema.agentStep.$inferInsert> = [];
    const toolCallRows: Array<typeof schema.toolCall.$inferInsert> = [];
    const toolCallStepIndices: Array<number | null> = [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = record(steps[index]) ?? {};
      const stepIndex = stepIndexOffset + index;
      stepRows.push({
        runId,
        stepIndex,
        finishReason: stringValue(step["finishReason"]) ?? null,
        usage: record(jsonSafe(step["usage"] ?? step["providerMetadata"])) ?? null,
        startedAt: new Date(),
        completedAt: new Date(),
      });

      const toolResults = new Map<string, UnknownRecord>();
      if (Array.isArray(step["toolResults"])) {
        for (const value of step["toolResults"]) {
          const result = record(value);
          const callId = stringValue(result?.["toolCallId"]);
          if (result && callId) toolResults.set(callId, result);
        }
      }

      if (Array.isArray(step["toolCalls"])) {
        for (const value of step["toolCalls"]) {
          const call = record(value);
          if (!call) continue;
          const name = stringValue(call["toolName"]) ?? stringValue(call["name"]);
          if (!name) continue;
          const providerToolCallId = stringValue(call["toolCallId"]);
          const result = providerToolCallId ? toolResults.get(providerToolCallId) : undefined;
          const externalMetadata = externalTools.metadataByModelName.get(name);
          const externalExecution = providerToolCallId
            ? externalTools.executionByToolCallId.get(providerToolCallId)
            : undefined;
          const rawInput = jsonSafe(call["input"] ?? call["args"] ?? {});
          // Canonical hash and byte count are computed once and reused for
          // both the normalized envelope and the persisted row instead of
          // re-hashing / re-serializing the same input twice.
          const rawInputHash = externalExecution?.inputHash ?? sha256Canonical(rawInput);
          const rawInputJson = JSON.stringify(rawInput);
          const inputNormalized = externalMetadata
            ? {
                external: true,
                inputHash: rawInputHash,
                inputByteCount: externalExecution?.inputBytes ?? Buffer.byteLength(rawInputJson),
              }
            : rawInput;
          const externalOutput = externalMetadata
            ? {
                external: true,
                outputHash: externalExecution?.outputHash ?? null,
                outputByteCount: externalExecution?.outputBytes ?? null,
                rawOutputByteCount: externalExecution?.rawOutputBytes ?? null,
                truncated: externalExecution?.outputTruncated ?? false,
                sanitization: externalExecution?.sanitizationSummary ?? null,
              }
            : null;
          toolCallRows.push({
            userId,
            runId,
            stepId: null,
            providerToolCallId: providerToolCallId ?? null,
            toolName: externalMetadata ? "connected_source" : name,
            classification: externalMetadata?.risk ?? toolRisk(name),
            connectionId: externalMetadata?.connectionId ?? null,
            catalogKey: externalMetadata?.catalogKey ?? null,
            sourceToolName: externalMetadata?.sourceToolName ?? null,
            modelToolName: externalMetadata?.modelToolName ?? null,
            approvedFingerprint: externalMetadata?.approvedFingerprint ?? null,
            inputNormalized,
            inputHash: externalExecution?.inputHash ?? (externalMetadata ? sha256Canonical(inputNormalized) : rawInputHash),
            outputNormalized: externalMetadata
              ? externalOutput
              : result
                ? jsonSafe(result["output"] ?? result["result"] ?? result)
                : null,
            status: externalExecution?.errorCode ? "error" : result ? "ok" : "error",
            errorCode: externalExecution?.errorCode ?? (result ? null : "no_result"),
            inputBytes: externalExecution?.inputBytes ?? null,
            outputBytes: externalExecution?.outputBytes ?? null,
            outputHash: externalExecution?.outputHash ?? null,
            outputTruncated: externalExecution?.outputTruncated ?? null,
            upstreamDurationMs: externalExecution?.upstreamDurationMs ?? null,
            sanitizationSummary: externalExecution?.sanitizationSummary ?? null,
            startedAt: new Date(),
            completedAt: externalExecution || result ? new Date() : null,
          });
          toolCallStepIndices.push(stepIndex);
        }
      }
    }
    const insertedSteps = await tx
      .insert(schema.agentStep)
      .values(stepRows)
      .returning({ id: schema.agentStep.id, stepIndex: schema.agentStep.stepIndex });
    const stepIdByIndex = new Map(insertedSteps.map((row) => [row.stepIndex, row.id]));
    for (let index = 0; index < toolCallRows.length; index += 1) {
      const stepIndex = toolCallStepIndices[index];
      if (stepIndex !== null && stepIndex !== undefined) {
        const stepId = stepIdByIndex.get(stepIndex);
        if (stepId) toolCallRows[index]!.stepId = stepId;
      }
    }
    if (toolCallRows.length > 0) {
      await tx
        .insert(schema.toolCall)
        .values(toolCallRows)
        .onConflictDoNothing({ target: [schema.toolCall.runId, schema.toolCall.providerToolCallId] });
    }
  }
}
