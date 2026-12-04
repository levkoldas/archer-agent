"use client";
import { tokenAnalysisArtifactSchema } from "@robinhood-agent/shared";
import { TokenAnalysisArtifact } from "@/components/token-analysis/token-analysis-workspace";

import { useChat } from "@ai-sdk/react";
import { APICallError, DefaultChatTransport, type ChatStatus, type UIMessage } from "ai";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronUpIcon,
  Clock3,
  Cable,
  Check,
  ListOrdered,
  Radio,
  ShieldCheck,
  TrendingUp,
  WalletCards,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { ApiClientError, apiErrorMessage, useQueryKeys, useApiQuery } from "@/lib/api";
import { guestChatRequest } from "@/lib/guest-chat-request";
import { BrandMark, PRODUCT_NAME } from "@/components/brand-mark";
import { UserMessageBubble } from "@/components/user-message-bubble";
import { RunReceipt } from "@/components/agent/run-receipt";
import { stockTokenChartArtifactSchema, type StockTokenChartArtifact } from "@/lib/stock-token-agent-artifacts";
import { equityResearchArtifactSchema, type EquityResearchArtifact } from "@robinhood-agent/shared";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Confirmation, ConfirmationRequest, ConfirmationTitle } from "@/components/ai-elements/confirmation";

// Tool-card renderers are code-split: the chart/chain/trade cards pull in
// heavy dependencies (recharts, wagmi hooks, chain/browser code) that should
// never ship in the initial chat bundle. They only mount when the agent emits
// the corresponding tool part.
const StockTokenChatChartCard = dynamic(
  () => import("@/components/stocks/stock-token-chat-chart-card").then((module) => module.StockTokenChatChartCard),
  { ssr: false, loading: () => <div className="h-72 animate-pulse rounded-xl bg-white/[0.02]" /> },
);
const ResearchAgentArtifact = dynamic(
  () => import("@/components/research/research-agent-artifact").then((module) => module.ResearchAgentArtifact),
  { ssr: false, loading: () => <div className="h-48 animate-pulse rounded-xl bg-white/[0.02]" /> },
);
const TradeConfirmationCard = dynamic(
  () => import("@/components/trade-confirmation-card").then((module) => module.TradeConfirmationCard),
  { ssr: false, loading: () => <div className="h-40 animate-pulse rounded-xl bg-white/[0.02]" /> },
);
const TransactionConfirmationCard = dynamic(
  () => import("@/components/chain/transaction-confirmation-card").then((module) => module.TransactionConfirmationCard),
  { ssr: false, loading: () => <div className="h-48 animate-pulse rounded-xl bg-white/[0.02]" /> },
);
import { PromptInput } from "@/components/ai-elements/prompt-input";

type ToolPart = Extract<UIMessage["parts"][number], { type: `tool-${string}` }>;
type DynamicToolPart = Extract<UIMessage["parts"][number], { type: "dynamic-tool" }>;
export type AgentChatMessage = UIMessage & { runId?: string | null };
type ChatMode = "account" | "guest";
type GuestChatIssue = "rate_limited" | "too_long" | "invalid" | "unavailable";
type ExamplePrompt = {
  label: string;
  prompt: string;
  icon: typeof TrendingUp;
};

/** Mirrors the GET /api/robinhood/status response (local persisted state). */
const robinhoodConnectionStatusSchema = z.object({
  connected: z.boolean(),
  configured: z.boolean(),
  enabled: z.boolean(),
  available: z.boolean(),
  connectedAt: z.string().nullable().optional(),
  lastUsedAt: z.string().nullable().optional(),
});
const GUEST_LOGIN_HREF = "/login?next=%2Fagent";
const PROVIDER_ERROR_MESSAGE = "The model provider could not process this request.";

function guestChatCopy(issue: GuestChatIssue): { title: string; description: string } {
  switch (issue) {
    case "rate_limited":
      return {
        title: "That's the free guest limit for now",
        description: "Wait about a minute, or sign in for a full account without this cap.",
      };
    case "too_long":
      return {
        title: "This message is too long",
        description: "Shorten the message and try again.",
      };
    case "invalid":
      return {
        title: "This message couldn't be sent",
        description: "Check the message. If it is long, shorten it and try again.",
      };
    case "unavailable":
      return {
        title: "Guest chat hit a snag",
        description: "Try once more in a moment. Sign in if you want a more reliable session.",
      };
    default: {
      const exhaustive: never = issue;
      return exhaustive;
    }
  }
}

const chatErrorCode = z.object({ code: z.string() });

function chatRequestError(error: Error): ApiClientError | undefined {
  if (!APICallError.isInstance(error) || error.statusCode === undefined) return;
  let body: unknown;
  try {
    body = JSON.parse(error.responseBody ?? "");
  } catch {
    // A proxy or network error may have no JSON body; keep the status.
  }
  const parsed = chatErrorCode.safeParse(body);
  return new ApiClientError(error.statusCode, parsed.data?.code ?? "unknown", error.message);
}

function guestIssueFromError(error: Error): GuestChatIssue {
  switch (APICallError.isInstance(error) ? error.statusCode : undefined) {
    case 429: return "rate_limited";
    case 413: return "too_long";
    case 400: return "invalid";
    default: return "unavailable";
  }
}

function notifyGuestChatIssue(issue: GuestChatIssue, onSignIn: () => void) {
  const copy = guestChatCopy(issue);
  const show = issue === "unavailable" ? toast.error : toast.warning;
  show(copy.title, {
    id: `guest-chat-${issue}`,
    description: copy.description,
    duration: 8000,
    action: {
      label: "Sign in",
      onClick: onSignIn,
    },
  });
}

function ChatErrorBanner({ error, guest }: { error: Error; guest: boolean }) {
  if (error.message === PROVIDER_ERROR_MESSAGE) {
    return (
      <div className="error-banner" role="alert">
        The model provider could not process this request. Try again or ask the operator to check provider status.
      </div>
    );
  }

  if (!guest) {
    return (
      <div className="error-banner" role="alert">
        {apiErrorMessage(chatRequestError(error), "Something went wrong while processing your request. Try again.")}
      </div>
    );
  }

  const issue = guestIssueFromError(error);
  const copy = guestChatCopy(issue);

  return (
    <div className={issue === "unavailable" ? "error-banner" : "error-banner is-notice"} role="alert">
      {copy.title} {copy.description} <Link href={GUEST_LOGIN_HREF}>Sign in</Link>
    </div>
  );
}

function isToolPart(part: UIMessage["parts"][number]): part is ToolPart {
  return part.type.startsWith("tool-");
}

function isDynamicToolPart(part: UIMessage["parts"][number]): part is DynamicToolPart {
  return part.type === "dynamic-tool";
}

const externalMetadataSchema = z.object({
  kind: z.literal("connected_source"),
  connectionLabel: z.string().min(1).max(64),
  connectionType: z.string().min(1).max(64),
  toolLabel: z.string().min(1).max(80),
});
const externalResultSchema = z.object({
  kind: z.literal("connected_source_result"),
  source: z.object({ label: z.string(), tool: z.string() }),
  data: z.unknown(),
  truncated: z.boolean(),
});

/**
 * Parse a completed `showStockTokenChart` tool part into the versioned chart
 * artifact (§49-§50). Persisted tool parts are cast back to
 * `UIMessage["parts"]` without field-by-field runtime validation, so any
 * specialized renderer must validate the specific artifact it consumes.
 * Malformed or unknown historical data simply fails closed (returns null) —
 * it never crashes chat.
 */
function stockTokenChartArtifactFromToolPart(part: ToolPart): StockTokenChartArtifact | null {
  if (part.type !== "tool-showStockTokenChart" || part.state !== "output-available" || !("output" in part)) {
    return null;
  }
  const parsed = stockTokenChartArtifactSchema.safeParse(part.output);
  return parsed.success ? parsed.data : null;
}

// Tool part types that emit equity-research artifacts. The parser is gated on
// these so the heavy discriminatedUnion schema is never run over unrelated
// tool outputs (quotes, balances, positions, …) on every streamed chunk.
const EQUITY_RESEARCH_ARTIFACT_TOOL_TYPES = new Set([
  "tool-get_equity_research_overview",
  "tool-get_equity_financials",
  "tool-get_equity_filings",
  "tool-compare_equities",
  "tool-get_equity_research_sources",
]);

function equityResearchArtifactFromToolPart(part: ToolPart): EquityResearchArtifact | null {
  if (
    !EQUITY_RESEARCH_ARTIFACT_TOOL_TYPES.has(part.type) ||
    part.state !== "output-available" ||
    !("output" in part)
  ) {
    return null;
  }
  const parsed = equityResearchArtifactSchema.safeParse(part.output);
  return parsed.success ? parsed.data : null;
}

/**
 * Structural rich-artifact detection (§70): a message contains a resolved
 * Stock Token chart only when one of its tool parts parses as a valid
 * `resolution: "resolved"` chart artifact. Assistant text is never searched.
 */
function messageHasResolvedStockTokenChart(message: UIMessage): boolean {
  return message.parts.some((part) => {
    if (!isToolPart(part)) return false;
    const artifact = stockTokenChartArtifactFromToolPart(part);
    return artifact?.resolution === "resolved";
  });
}

function chainActionIntentIdFromToolPart(part: ToolPart): string | null {
  if (part.type !== "tool-proposeChainAction" || part.state !== "output-available" || !("output" in part)) {
    return null;
  }
  const output = part.output;
  if (!output || typeof output !== "object") return null;
  const id = (output as Record<string, unknown>)["id"];
  return typeof id === "string" && id.length > 0 ? id : null;
}

function chainActionProposalFailureFromToolPart(part: ToolPart): string | null {
  if (part.type !== "tool-proposeChainAction") return null;
  if (part.state === "output-error") {
    return "The proposed action was invalid or preparation failed before an approval could be created.";
  }
  if (part.state !== "output-available" || !("output" in part)) return null;
  const output = part.output;
  if (!output || typeof output !== "object") {
    return "The action did not return a valid approval record.";
  }
  const error = (output as Record<string, unknown>)["error"];
  if (typeof error === "string" && error.trim()) return error.trim();
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>)["message"];
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return chainActionIntentIdFromToolPart(part) ? null : "The action did not return a valid approval record.";
}

/**
 * Brokerage approval card detection (§32): a durable awaiting-approval result
 * from the application-owned trade/cancel proposal tools carries an opaque
 * intentId. Only then is the server-backed review card rendered; the tool
 * output itself is never treated as authoritative execution terms.
 */
function tradeApprovalIntentIdFromToolPart(part: ToolPart): string | null {
  if (
    (part.type !== "tool-proposeTradeIntent" && part.type !== "tool-proposeCancelIntent") ||
    part.state !== "output-available" ||
    !("output" in part)
  ) {
    return null;
  }
  const output = part.output;
  if (!output || typeof output !== "object") return null;
  const record = output as Record<string, unknown>;
  if (record["status"] !== "awaiting_approval") return null;
  const intentId = record["intentId"];
  return typeof intentId === "string" && intentId.length > 0 ? intentId : null;
}

function hasRenderableMessageContent(message: UIMessage, guest: boolean): boolean {
  return message.parts.some((part) => {
    if (part.type === "text") return part.text.trim().length > 0;
    if (!guest && isDynamicToolPart(part)) {
      return externalMetadataSchema.safeParse(part.toolMetadata).success;
    }
    if (!guest && isToolPart(part)) {
      return (
        externalMetadataSchema.safeParse(part.toolMetadata).success ||
        part.state === "approval-requested" ||
        chainActionIntentIdFromToolPart(part) !== null ||
        chainActionProposalFailureFromToolPart(part) !== null ||
        tradeApprovalIntentIdFromToolPart(part) !== null ||
        stockTokenChartArtifactFromToolPart(part) !== null ||
        equityResearchArtifactFromToolPart(part) !== null
      );
    }
    return false;
  });
}

/** Deterministic snapshot key for authoritative server message state (§13). */
function serverMessageSnapshotKey(messages: readonly AgentChatMessage[]): string {
  return JSON.stringify(
    messages.map((message) => ({
      id: message.id,
      role: message.role,
      parts: message.parts,
      runId: message.runId ?? null,
    })),
  );
}

function AssistantActivityIndicator() {
  return (
    <>
      <span className="chat-thinking-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="sr-only">Archer is thinking.</span>
    </>
  );
}

function AssistantPendingMessage() {
  return (
    <Message from="assistant" className="is-pending">
      <BrandMark className="chat-bubble-mark" />
      <MessageContent className="chat-bubble-pending" role="status" aria-live="polite" aria-busy="true">
        <AssistantActivityIndicator />
      </MessageContent>
    </Message>
  );
}

type AgentChatProps = {
  conversationId: string;
  initialMessages: AgentChatMessage[];
  earlierMessages?: AgentChatMessage[];
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  onLoadEarlier?: () => void;
  initialPrompt?: string;
  initialDraft?: string;
  analysisReference?: { analysisId: string; revision: number };
  onConversationUpdated?: (historyRewritten: boolean) => void;
  mode?: ChatMode;
  /**
   * Authoritative server-history revision signal (§13.1): changes whenever
   * the persisted conversation materially changes, so the client can reconcile
   * its persistent AI SDK Chat state with server truth.
   */
  serverRevision?: number | null;
};

export function AgentChat(props: AgentChatProps) {
  return props.mode === "guest"
    ? <AgentChatContent {...props} brokerageConnected={false} />
    : <AccountAgentChat {...props} />;
}

function AccountAgentChat(props: AgentChatProps) {
  const queryKeys = useQueryKeys();
  // Local persisted brokerage state only — never contacts the brokerage MCP.
  // It drives the UI copy (whether brokerage/account prompts are advertised),
  // not the agent's actual tool surface.
  const { data: connectionResponse } = useApiQuery<unknown>(queryKeys.robinhoodConnection, "/api/robinhood/status", {
    staleTime: 30_000,
  });
  const connection = useMemo(() => {
    const parsed = robinhoodConnectionStatusSchema.safeParse(connectionResponse);
    return parsed.success ? parsed.data : undefined;
  }, [connectionResponse]);
  return <AgentChatContent {...props} brokerageConnected={connection?.available === true} />;
}

function AgentChatContent(props: AgentChatProps & { brokerageConnected: boolean }) {
  const mode = props.mode ?? "account";
  const { analysisReference, brokerageConnected, onConversationUpdated } = props;
  const router = useRouter();
  const handleGuestLogin = useCallback(() => {
    router.push(GUEST_LOGIN_HREF);
  }, [router]);
  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: mode === "guest" ? "/api/chat/guest" : "/api/chat",
        prepareSendMessagesRequest: ({ id, messages, body }) => {
          if (mode === "guest") return { body: guestChatRequest(messages) };
          const replacement: unknown = body?.["replaceFromMessageId"];
          return {
            body: {
              id,
              ...(analysisReference ? { analysisReference } : {}),
              message: messages[messages.length - 1],
              ...(typeof replacement === "string" ? { replaceFromMessageId: replacement } : {}),
            },
          };
        },
      }),
    [analysisReference, mode],
  );

  // A server-history refetch may finish after the user message is durable but
  // before the assistant message is. Keep the streamed response authoritative
  // until a later snapshot explicitly contains its message id; otherwise a
  // perfectly rendered response can disappear when that behind-the-stream
  // snapshot arrives.
  const awaitingServerPersistence = useRef(false);
  const pendingResponseMessageId = useRef<string | null>(null);
  const activeTurn = useRef<{ rewritesHistory: boolean; restore: boolean } | null>(null);
  const [sendError, setSendError] = useState<Error>();

  const { messages, sendMessage, setMessages, status, stop, error } = useChat({
    id: props.conversationId,
    messages: props.initialMessages,
    transport,
    onFinish: ({ message, isError, isAbort }) => {
      const hasAssistantMessage = message.parts.some((part) => part.type !== "reasoning" && part.type !== "step-start");
      if (mode === "account") {
        // A stopped response may never get a durable assistant row. Do not
        // block subsequent canonical history snapshots on that message id.
        awaitingServerPersistence.current = !isError && !isAbort && hasAssistantMessage;
        pendingResponseMessageId.current = awaitingServerPersistence.current ? message.id : null;
      }
      const turn = activeTurn.current;
      if (turn && (isError || isAbort) && !hasAssistantMessage) turn.restore = true;
      onConversationUpdated?.(turn?.rewritesHistory ?? false);
    },
    onError: (caught) => {
      if (mode !== "guest") return;
      notifyGuestChatIssue(caught instanceof Error ? guestIssueFromError(caught) : "unavailable", handleGuestLogin);
    },
  });

  const sentInitial = useRef(false);
  const chatError = sendError ?? error;
  const earlierMessages = useMemo(() => props.earlierMessages ?? [], [props.earlierMessages]);
  const hasMessages = messages.length > 0 || earlierMessages.length > 0;
  const guest = mode === "guest";

  // ---------------------------------------------------------------------
  // §12: EVERY hook runs unconditionally before any conditional rendering.
  // The chat transitions between empty and populated states, so hook order
  // must be stable across that transition.
  // ---------------------------------------------------------------------
  const mutableMessageIds = useMemo(() => new Set(messages.map((message) => message.id)), [messages]);
  const serverSnapshotMessages = useMemo(
    () => [...earlierMessages, ...props.initialMessages],
    [earlierMessages, props.initialMessages],
  );
  const serverSnapshotKey = useMemo(() => serverMessageSnapshotKey(serverSnapshotMessages), [serverSnapshotMessages]);
  const lastReconciledRevision = useRef<number | null>(null);
  const lastReconciledKey = useRef<string | null>(null);

  // §13.2/§13.4: when the chat becomes terminal (ready/error) and the
  // authoritative server history changed, reconcile the persistent Chat
  // instance with the server snapshot (which is also server-side filtered,
  // e.g. hidden reasoning). Never overwrite an actively streaming response.
  useEffect(() => {
    if (status !== "ready" && status !== "error") return;
    if (props.serverRevision === undefined) return;
    if (awaitingServerPersistence.current) {
      const responseMessageId = pendingResponseMessageId.current;
      if (!responseMessageId || !serverSnapshotMessages.some((message) => message.id === responseMessageId)) return;
      awaitingServerPersistence.current = false;
      pendingResponseMessageId.current = null;
    }
    if (lastReconciledRevision.current === props.serverRevision && lastReconciledKey.current === serverSnapshotKey) {
      return;
    }
    lastReconciledRevision.current = props.serverRevision;
    lastReconciledKey.current = serverSnapshotKey;
    // `earlierMessages` is rendered separately and must never be copied into
    // the AI SDK's mutable latest-message window, or loading history duplicates
    // those older rows on every later reconciliation.
    setMessages(props.initialMessages);
  }, [status, props.serverRevision, serverSnapshotKey, serverSnapshotMessages, props.initialMessages, setMessages]);

  const startTurn = useCallback(
    (text: string, replaceFromMessageId?: string) => {
      const trimmed = text.trim();
      if (!trimmed || activeTurn.current || status === "submitted" || status === "streaming") return;
      const replaceIndex = replaceFromMessageId ? messages.findIndex((message) => message.id === replaceFromMessageId) : -1;
      if (replaceFromMessageId && replaceIndex === -1) return;

      const turn = { rewritesHistory: replaceIndex !== -1, restore: false };
      activeTurn.current = turn;
      setSendError(undefined);
      if (!guest) {
        awaitingServerPersistence.current = true;
        pendingResponseMessageId.current = null;
      }

      if (turn.rewritesHistory) setMessages((current) => current.slice(0, replaceIndex));
      return sendMessage(
        { text: trimmed },
        !guest && replaceFromMessageId ? { body: { replaceFromMessageId } } : undefined,
      ).then(() => {
        if (turn.restore) setMessages(messages);
      }).catch((caught: unknown) => {
        awaitingServerPersistence.current = false;
        pendingResponseMessageId.current = null;
        setMessages(messages);
        const failure = caught instanceof Error ? caught : new Error("The message could not be sent.");
        setSendError(failure);
        if (guest) notifyGuestChatIssue(guestIssueFromError(failure), handleGuestLogin);
        onConversationUpdated?.(turn.rewritesHistory);
      }).finally(() => {
        activeTurn.current = null;
      });
    },
    [messages, sendMessage, setMessages, status, guest, handleGuestLogin, onConversationUpdated],
  );

  const submitMessage = useCallback((text: string) => startTurn(text) !== undefined, [startTurn]);
  const repromptFromUserMessage = useCallback(async (messageId: string, text: string) => {
    await startTurn(text, messageId);
  }, [startTurn]);

  // Stable callback so the memoized composer subtree does not re-render on
  // every streamed chunk just because a new `() => void stop()` closure was
  // created.
  const handleStop = useCallback(() => void stop(), [stop]);

  useEffect(() => {
    if (!props.initialPrompt || sentInitial.current || messages.length > 0) return;
    sentInitial.current = submitMessage(props.initialPrompt);
  }, [props.initialPrompt, messages.length, submitMessage]);

  useEffect(() => {
    if (!guest) return;
    try {
      if (sessionStorage.getItem("archer-guest-welcome")) return;
      sessionStorage.setItem("archer-guest-welcome", "1");
    } catch {
      // Private browsing can block sessionStorage; still show the note once this mount.
    }
    toast("You're chatting as a guest", {
      id: "guest-welcome",
      description: "Free guest chats are paced. Sign in to skip the limit, save history, and connect Robinhood.",
      duration: 8000,
      action: {
        label: "Sign in",
        onClick: handleGuestLogin,
      },
    });
  }, [guest, handleGuestLogin]);

  if (!hasMessages) {
    return (
      <div className="agent-chat-surface">
        <div className="agent-chat-empty">
          <div className="agent-welcome">
            <BrandMark className="agent-welcome-mark" eager />
            <h1>{guest ? "Where should we begin?" : "What can I help with?"}</h1>
            <p>
              {guest
                ? "Ask about Robinhood Chain, Stock Tokens, or how Archer prepares actions for approval. Sign in for wallet and account-specific answers."
                : brokerageConnected
                  ? "Ask about Robinhood Chain, your wallet, Stock Tokens, swap and bridge quotes — or your connected Robinhood account, portfolio and orders."
                  : "Ask about Robinhood Chain, your wallet, Stock Tokens, swap and bridge quotes, or onchain analysis."}
            </p>
            {chatError ? <ChatErrorBanner error={chatError} guest={guest} /> : null}
          </div>
        </div>
        <div className="agent-composer-dock">
          <ChatComposer
            status={status}
            onSubmit={submitMessage}
            onStop={handleStop}
            showStarters
            initialDraft={props.initialDraft}
            mode={mode}
            brokerageConnected={brokerageConnected}
          />
        </div>
      </div>
    );
  }

  const displayMessages = [...earlierMessages, ...messages];
  const responseActive = status === "submitted" || status === "streaming";
  const lastDisplayMessage = displayMessages[displayMessages.length - 1];
  const chatBusy = responseActive;

  return (
    <div className="agent-chat-surface">
      <Conversation className="agent-conversation">
        <ConversationScrollButton />
        <ConversationContent className="agent-conversation-content">
          {props.hasEarlier && (
            <div className="flex justify-center">
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => props.onLoadEarlier?.()}
                disabled={props.loadingEarlier}
              >
                <ChevronUpIcon className="size-3.5" />
                {props.loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
              </Button>
            </div>
          )}

          {displayMessages.map((message) => (
            <MessageRow
              key={message.id}
              message={message}
              guest={guest}
              responseActive={responseActive}
              isLastDisplayMessage={message.id === lastDisplayMessage?.id}
              canMutate={mutableMessageIds.has(message.id)}
              disabled={chatBusy}
              onReprompt={repromptFromUserMessage}
            />
          ))}

          {responseActive && lastDisplayMessage?.role !== "assistant" ? <AssistantPendingMessage /> : null}

          {chatError ? <ChatErrorBanner error={chatError} guest={guest} /> : null}
        </ConversationContent>
      </Conversation>

      <div className="agent-composer-dock">
        <ChatComposer status={status} onSubmit={submitMessage} onStop={handleStop} mode={mode} />
      </div>
    </div>
  );
}

/**
 * One rendered chat row. Memoized so that during token streaming only the
 * message whose object identity changed re-renders: unchanged messages skip
 * the artifact zod parses, markdown rendering, and receipt wiring entirely.
 */
const MessageRow = memo(function MessageRow({
  message,
  guest,
  responseActive,
  isLastDisplayMessage,
  canMutate,
  disabled,
  onReprompt,
}: {
  message: AgentChatMessage;
  guest: boolean;
  responseActive: boolean;
  isLastDisplayMessage: boolean;
  canMutate: boolean;
  disabled: boolean;
  onReprompt: (messageId: string, text: string) => Promise<void>;
}) {
  const hasRenderableContent = hasRenderableMessageContent(message, guest);
  const hasResolvedStockChart = messageHasResolvedStockTokenChart(message);
  const isPendingAssistant =
    responseActive && message.role === "assistant" && isLastDisplayMessage && !hasRenderableContent;

  if (message.role === "assistant" && !hasRenderableContent && !isPendingAssistant) return null;

  if (message.role === "user") {
    return (
      <UserMessageBubble message={message} canMutate={canMutate} disabled={disabled} onReprompt={onReprompt} />
    );
  }

  return (
    <Message from={message.role} className={isPendingAssistant ? "is-pending" : undefined}>
      <BrandMark className="chat-bubble-mark" />
      <div className="chat-assistant-stack">
        <MessageContent
          className={cn(
            isPendingAssistant ? "chat-bubble-pending" : undefined,
            hasResolvedStockChart ? "has-stock-chart" : undefined,
          )}
          role={isPendingAssistant ? "status" : undefined}
          aria-live={isPendingAssistant ? "polite" : undefined}
          aria-busy={isPendingAssistant || undefined}
        >
          {isPendingAssistant ? (
            <AssistantActivityIndicator />
          ) : (
            message.parts.map((part, index) => {
              if (part.type === "text") return <MessageResponse key={index}>{part.text}</MessageResponse>;
              if (part.type === "reasoning") return null;
              if (!guest && isDynamicToolPart(part)) return <ExternalSourceActivity key={index} part={part} />;
              if (!guest && isToolPart(part))
                return externalMetadataSchema.safeParse(part.toolMetadata).success ? (
                  <ExternalSourceActivity key={index} part={part} />
                ) : (
                  <ToolCard key={index} part={part} />
                );
              return null;
            })
          )}
        </MessageContent>
        {!isPendingAssistant && !guest ? <RunReceipt runId={message.runId ?? null} parts={message.parts} /> : null}
      </div>
    </Message>
  );
});

function ExternalSourceActivity({ part }: { part: DynamicToolPart | ToolPart }) {
  const metadata = externalMetadataSchema.safeParse(part.toolMetadata);
  if (!metadata.success) return null;
  const result =
    part.state === "output-available" && "output" in part ? externalResultSchema.safeParse(part.output) : null;
  const failed =
    part.state === "output-error" ||
    Boolean(result?.success && result.data.data && typeof result.data.data === "object" && "error" in result.data.data);
  const pending = part.state === "input-streaming" || part.state === "input-available";
  return (
    <Card className="my-2 border-border/50 bg-secondary/25 shadow-none" role={failed ? "alert" : "status"}>
      <CardContent className="flex items-center gap-3 p-3.5 sm:p-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary" aria-hidden>
          {pending ? <LoaderActivity /> : <Cable className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <strong className="truncate text-sm">{metadata.data.connectionLabel}</strong>
            <span className="text-xs text-muted-foreground">{metadata.data.toolLabel}</span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {pending
              ? "Reading approved external data…"
              : failed
                ? "This source could not complete the read. Try again shortly."
                : result?.success && result.data.truncated
                  ? "Read complete · large result safely shortened"
                  : "Read complete"}
          </p>
        </div>
        {!pending && !failed ? <Check className="size-4 shrink-0 text-primary" aria-label="Complete" /> : null}
      </CardContent>
    </Card>
  );
}

function LoaderActivity() {
  return <span className="size-4 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />;
}

function ChatComposer({
  initialDraft,
  status,
  onSubmit,
  onStop,
  showStarters = false,
  mode,
  brokerageConnected = false,
}: {
  initialDraft?: string | undefined;
  status: ChatStatus;
  onSubmit: (text: string) => boolean;
  onStop: () => void;
  showStarters?: boolean;
  mode: ChatMode;
  brokerageConnected?: boolean;
}) {
  const guest = mode === "guest";
  const examples = guest
    ? GUEST_EXAMPLE_PROMPTS
    : brokerageConnected
      ? [...CHAIN_EXAMPLE_PROMPTS, ...BROKERAGE_EXAMPLE_PROMPTS]
      : CHAIN_EXAMPLE_PROMPTS;

  return (
    <div className="agent-composer-wrap">
      {showStarters ? (
        <StarterPrompts
          disabled={status === "submitted" || status === "streaming"}
          examples={examples}
          onSubmit={onSubmit}
        />
      ) : null}
      <PromptInput
        initialDraft={initialDraft ?? ""}
        label={`Message ${PRODUCT_NAME}`}
        placeholder={
          guest ? `Ask ${PRODUCT_NAME}` : "Ask about Robinhood Chain, your wallet, Stock Tokens, or your account"
        }
        status={status}
        onSubmit={onSubmit}
        onStop={onStop}
      />
      {guest ? (
        <p className="agent-composer-note guest-composer-note">
          Guest chats are free and limited. Verify important information.{" "}
          <Link href="/login?next=%2Fagent">Sign in</Link> to skip the guest cap, save chats, and connect Robinhood.
        </p>
      ) : (
        <p className="agent-composer-note">Review onchain actions and trade details before approving anything.</p>
      )}
    </div>
  );
}

/**
 * Default authenticated starter prompts are Robinhood Chain / Web3-first:
 * network, wallet, Stock Token, swap/bridge and onchain-analysis. Brokerage
 * prompts are appended as a secondary set only when the brokerage is
 * connected; a disconnected brokerage is never advertised as active.
 */
const CHAIN_EXAMPLE_PROMPTS: readonly ExamplePrompt[] = [
  {
    label: "Robinhood Chain status",
    prompt: "What is the current status of Robinhood Chain and its network health?",
    icon: Radio,
  },
  {
    label: "Wallet balances",
    prompt: "Show me my Robinhood Chain wallet balances and Stock Token positions.",
    icon: WalletCards,
  },
  {
    label: "Stock Token quote",
    prompt: "What is the current RHJ reference price and DEX market for NVDA?",
    icon: TrendingUp,
  },
  {
    label: "Swap & bridge quotes",
    prompt: "Quote a swap and a bridge for moving value, with the best route and fees.",
    icon: ArrowLeftRight,
  },
  {
    label: "Onchain analysis",
    prompt: "Analyze my Robinhood Chain wallet activity, token holdings and recent onchain actions.",
    icon: ShieldCheck,
  },
];

const BROKERAGE_EXAMPLE_PROMPTS: readonly ExamplePrompt[] = [
  {
    label: "Portfolio snapshot",
    prompt: "What is my portfolio worth today, and what is my buying power?",
    icon: WalletCards,
  },
  {
    label: "Open orders",
    prompt: "Summarize my open orders and any pending approvals.",
    icon: ListOrdered,
  },
  {
    label: "Market quote",
    prompt: "Check the current quote and day change for NVDA.",
    icon: TrendingUp,
  },
  {
    label: "Active automations",
    prompt: "Which automations are active, and when do they run next?",
    icon: Clock3,
  },
];

const GUEST_EXAMPLE_PROMPTS: readonly ExamplePrompt[] = [
  {
    label: "Robinhood Chain",
    prompt: "What is Robinhood Chain, and how does in-app execution work there without a separate wallet setup?",
    icon: Radio,
  },
  {
    label: "Stock Tokens",
    prompt:
      "How do Stock Tokens on Robinhood Chain work, and what should an investor know about settlement and ownership?",
    icon: TrendingUp,
  },
  {
    label: "Approval first",
    prompt:
      "How does Archer turn a trade request into an inspectable Robinhood Chain order that still requires my approval before anything is placed?",
    icon: ShieldCheck,
  },
];

function StarterPrompts({
  examples,
  onSubmit,
  disabled,
}: {
  examples: readonly ExamplePrompt[];
  onSubmit: (text: string) => boolean;
  disabled: boolean;
}) {
  return (
    <div className="starter-prompts" aria-label="Suggested prompts">
      {examples.map(({ label, prompt, icon: Icon }) => (
        <button
          key={label}
          disabled={disabled}
          type="button"
          onClick={() => {
            void onSubmit(prompt);
          }}
        >
          <Icon size={15} aria-hidden />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

function ToolCard({ part }: { part: ToolPart }) {
  if (["tool-analyze_robinhood_token", "tool-get_robinhood_token_analysis"].includes(part.type) && part.state === "output-available" && "output" in part) {
    const artifact = tokenAnalysisArtifactSchema.safeParse(part.output);
    if (artifact.success && artifact.data.reportUrl === `/token-analysis/reports/${artifact.data.analysisId}`) return <TokenAnalysisArtifact report={artifact.data} />;
  }
  // Chart presentation artifacts are the only UI signal for inline Stock
  // Token charts (§52, §59): `tool-getStockTokenPrice` and every other tool
  // deliberately never mounts a chart.
  const chartArtifact = stockTokenChartArtifactFromToolPart(part);
  if (chartArtifact) {
    return <StockTokenChatChartCard artifact={chartArtifact} />;
  }

  const researchArtifact = equityResearchArtifactFromToolPart(part);
  if (researchArtifact) {
    return <ResearchAgentArtifact artifact={researchArtifact} />;
  }

  // Brokerage trade/cancellation approvals render as exact server-backed
  // review cards bound to the durable intent (§16, §20, §32).
  const tradeApprovalIntentId = tradeApprovalIntentIdFromToolPart(part);
  if (tradeApprovalIntentId) {
    return <TradeConfirmationCard intentId={tradeApprovalIntentId} />;
  }

  const chainActionIntentId = chainActionIntentIdFromToolPart(part);
  if (chainActionIntentId) {
    return <TransactionConfirmationCard intentId={chainActionIntentId} />;
  }

  const chainActionFailure = chainActionProposalFailureFromToolPart(part);
  if (chainActionFailure) {
    return (
      <Card className="border-destructive/40" role="alert">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base text-destructive">
            <AlertTriangle className="size-4" /> Could not prepare wallet action
          </CardTitle>
          <CardDescription>{chainActionFailure}</CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          No approval was created, so no request was sent to your browser wallet. Correct the action details and try
          again.
        </CardContent>
      </Card>
    );
  }

  const approval = "approval" in part ? part.approval : undefined;

  if (part.state !== "approval-requested") return null;

  return (
    <Confirmation state={part.state} approval={approval}>
      <ConfirmationTitle>Approval required for this action</ConfirmationTitle>
      <ConfirmationRequest>
        <p className="text-sm text-muted-foreground">
          Review the action details before approving. Nothing is submitted until you approve.
        </p>
      </ConfirmationRequest>
    </Confirmation>
  );
}
