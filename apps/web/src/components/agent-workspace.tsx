"use client";

import { useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { Archive, History, ListTodo, LoaderCircle, MessageSquare, Search, SquarePen } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { AgentChat, type AgentChatMessage } from "./agent-chat";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogCloseButton,
  DialogDescription,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiErrorMessage, apiFetch, useQueryKeys, useApiMutation, useApiQuery, type ApiClientError } from "@/lib/api";
import { formatShortDateTime } from "@/lib/datetime";
import { useDebouncedValue } from "@/lib/hooks";
import { cn } from "@/lib/utils";

type ConversationSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

type MessagePage = {
  items: AgentChatMessage[];
  prevCursor: string | null;
  nextCursor?: string | null;
  hasMore: boolean;
  newestSequence: number | null;
};

const MESSAGE_WINDOW = 200;
const MESSAGE_PAGE_SIZE = 50;

function automaticLoadError(error: ApiClientError, fallback: string): string {
  // Automatic background requests have no customer-entered values. If an
  // unclassified validator still fires below the route boundary, describe
  // the failed load instead of blaming input the customer never supplied.
  return error.code === "validation_failed" ? fallback : apiErrorMessage(error, fallback);
}

/** Chat-first workspace. Conversation management stays available without occupying the main canvas. */
export function AgentWorkspace({
  initialPrompt,
  initialDraft,
  analysisReference,
  initialConversationId,
  initialNewChat = false,
}: {
  initialPrompt?: string;
  initialDraft?: string;
  analysisReference?: { analysisId: string; revision: number };
  initialConversationId?: string;
  initialNewChat?: boolean;
}) {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(initialConversationId ?? null);
  const [prompt, setPrompt] = useState<string | undefined>(initialPrompt);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const initialCreateStarted = useRef(false);

  const debouncedQuery = useDebouncedValue(query.trim(), 150);
  const baseListQuery = useApiQuery<{ conversations: ConversationSummary[] }>(
    queryKeys.conversationsSearch(""),
    "/api/conversations",
    { staleTime: 15_000 },
  );
  const searchQuery = useApiQuery<{ conversations: ConversationSummary[] }>(
    queryKeys.conversationsSearch(debouncedQuery),
    () => `/api/conversations?q=${encodeURIComponent(debouncedQuery)}`,
    { enabled: historyOpen && debouncedQuery.length > 0, staleTime: 15_000 },
  );
  const historyListQuery = debouncedQuery.length > 0 ? searchQuery : baseListQuery;
  const conversations = baseListQuery.data?.conversations ?? [];
  const historyConversations = historyListQuery.data?.conversations ?? [];

  const createMutation = useApiMutation<{ conversation: ConversationSummary }, void>("/api/conversations", "POST", {
    // The POST response is the canonical row and onSuccess inserts it into the
    // list cache below. Invalidating here immediately forced a redundant GET
    // after every new chat; if that background refresh failed, TanStack Query
    // retained the valid cache but switched the query into an error state,
    // which used to surface as a global "Unable to load conversations" banner.
    invalidates: [],
    onSuccess: (payload) => {
      queryClient.setQueryData<{ conversations: ConversationSummary[] }>(
        queryKeys.conversationsSearch(""),
        (current) => ({
          conversations: [
            payload.conversation,
            ...(current?.conversations ?? []).filter((conversation) => conversation.id !== payload.conversation.id),
          ],
        }),
      );
      // §15: the new conversation is empty by construction — seed the message
      // window cache so selecting it does not fire an immediate GET of the
      // same empty conversation.
      queryClient.setQueryData<InfiniteData<MessagePage, string | null>>(
        queryKeys.conversationMessages(payload.conversation.id),
        {
          pages: [{ items: [], prevCursor: null, hasMore: false, newestSequence: null }],
          pageParams: [null],
        },
      );
      setSelectedId(payload.conversation.id);
      setQuery("");
      setHistoryOpen(false);
    },
  });

  const archiveMutation = useApiMutation<void, { id: string }>(
    (variables) => `/api/conversations/${encodeURIComponent(variables.id)}`,
    "DELETE",
    {
      invalidates: [queryKeys.conversations],
      onSuccess: async (_data, { id }) => {
        const lists = { queryKey: queryKeys.conversations };
        await queryClient.cancelQueries(lists);
        queryClient.setQueriesData<{ conversations: ConversationSummary[] }>(lists, (current) => current && ({
          conversations: current.conversations.filter((conversation) => conversation.id !== id),
        }));
        setSelectedId((current) => current === id ? null : current);
        queryClient.removeQueries({ queryKey: queryKeys.conversationMessages(id), exact: true });
      },
    },
  );

  const activeId = selectedId ?? (initialNewChat && !createMutation.isSuccess ? null : (conversations[0]?.id ?? null));
  const activeConversation = conversations.find((conversation) => conversation.id === activeId);

  const messagesQuery = useInfiniteQuery<
    MessagePage,
    ApiClientError,
    InfiniteData<MessagePage, string | null>,
    ReturnType<typeof queryKeys.conversationMessages>,
    string | null
  >({
    queryKey: queryKeys.conversationMessages(activeId ?? ""),
    queryFn: ({ pageParam, signal }) => {
      const conversationPathId = encodeURIComponent(activeId ?? "");
      const url = pageParam
        ? `/api/conversations/${conversationPathId}/messages?before=${encodeURIComponent(pageParam)}&limit=${MESSAGE_PAGE_SIZE}`
        : `/api/conversations/${conversationPathId}/messages?limit=${MESSAGE_WINDOW}`;
      return apiFetch<MessagePage>(url, { signal });
    },
    initialPageParam: null,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? (lastPage.prevCursor ?? undefined) : undefined),
    enabled: activeId !== null,
    staleTime: 30_000,
  });

  const pages = useMemo(() => messagesQuery.data?.pages ?? [], [messagesQuery.data?.pages]);
  const messages = pages[0]?.items ?? [];
  const earlierMessages = useMemo(() => pages.slice(1).reverse().flatMap((page) => page.items), [pages]);

  // TanStack Query deliberately preserves the last successful data when a
  // background refetch fails. Treat that as usable stale data rather than a
  // foreground outage; only enter recovery UI when there is no snapshot to
  // render at all. This keeps transient list/message refresh failures from
  // interrupting an otherwise healthy chat.
  const conversationsUnavailable = baseListQuery.isError && baseListQuery.data === undefined;
  const messagesUnavailable = messagesQuery.isError && messagesQuery.data === undefined;
  const historyUnavailable = historyListQuery.isError && historyListQuery.data === undefined;

  useEffect(() => {
    if (!baseListQuery.isSuccess || initialCreateStarted.current) return;
    initialCreateStarted.current = true;
    if (!initialNewChat && baseListQuery.data.conversations.length > 0) return;
    void createMutation
      .mutateAsync(undefined)
      .catch((cause: unknown) => setError(apiErrorMessage(cause, "Unable to create a conversation.")));
  }, [baseListQuery.isSuccess, baseListQuery.data, createMutation, initialNewChat]);

  async function newConversation() {
    try {
      setError(null);
      setPrompt(undefined);
      await createMutation.mutateAsync(undefined);
    } catch (cause) {
      setError(apiErrorMessage(cause, "Unable to create a conversation."));
    }
  }

  const messagesError = messagesUnavailable && messagesQuery.error
    ? automaticLoadError(messagesQuery.error, "Unable to load this chat history. Reload the conversation and try again.")
    : null;
  const conversationsError = conversationsUnavailable && baseListQuery.error
    ? automaticLoadError(baseListQuery.error, "Unable to load conversations. Try again.")
    : null;
  if (baseListQuery.isPending && selectedId === null) {
    return (
      <div className="agent-loading agent-loading-full">
        <LoaderCircle className="spin" size={18} aria-hidden /> Loading conversations…
      </div>
    );
  }

  return (
    <div className="agent-workspace">
      <header className="agent-toolbar">
        <div className="agent-conversation-title" title={activeConversation?.title}>
          {activeConversation?.title || "New chat"}
        </div>
        <div className="agent-toolbar-actions">
          <Link href="/todos" prefetch={false} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "agent-tasks-button")}>
            <ListTodo className="size-4" />
            <span className="hidden sm:inline">Tasks</span>
          </Link>
          <Button variant="ghost" size="sm" type="button" onClick={() => setHistoryOpen(true)}>
            <History className="size-4" />
            <span className="hidden sm:inline">History</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => void newConversation()}
            disabled={createMutation.isPending}
            aria-label="New chat"
            title="New chat"
          >
            {createMutation.isPending ? <LoaderCircle className="spin size-4" /> : <SquarePen className="size-4" />}
            <span>New chat</span>
          </Button>
        </div>
      </header>

      {(error || conversationsError) && (
        <div className="agent-notice-wrap">
          <div className="error-banner" role="alert">
            {error ?? conversationsError}
          </div>
        </div>
      )}

      <div className="agent-chat-column">
        {activeId ? (
          messagesQuery.isPending ? (
            <div className="agent-loading agent-loading-full">
              <LoaderCircle className="spin" size={18} aria-hidden /> Loading chat…
            </div>
          ) : messagesUnavailable ? (
            <div className="agent-chat-recovery" role="alert">
              <MessageSquare size={22} aria-hidden />
              <strong>Chat history couldn’t load</strong>
              <p>{messagesError}</p>
              <Button type="button" variant="secondary" onClick={() => void messagesQuery.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <AgentChat
              key={activeId}
              conversationId={activeId}
              initialMessages={messages}
              earlierMessages={earlierMessages}
              hasEarlier={messagesQuery.hasNextPage}
              loadingEarlier={messagesQuery.isFetchingNextPage}
              onLoadEarlier={() => {
                setError(null);
                void messagesQuery.fetchNextPage().then(({ error: cause }) => {
                  if (cause?.code === "conversation_history_changed") {
                    void messagesQuery.refetch();
                  } else if (cause) {
                    setError(automaticLoadError(cause, "Unable to load earlier messages. Try again."));
                  }
                });
              }}
              serverRevision={messagesQuery.data?.pages[0]?.newestSequence ?? null}
              {...(prompt ? { initialPrompt: prompt } : {})}
              {...(initialDraft ? { initialDraft } : {})}
              {...(analysisReference ? { analysisReference } : {})}
              onConversationUpdated={(historyRewritten) => {
                setPrompt(undefined);
                void baseListQuery.refetch();
                if (!activeId) return;
                const path = `/api/conversations/${encodeURIComponent(activeId)}/messages`;
                const key = queryKeys.conversationMessages(activeId);
                const refresh = () => queryClient.invalidateQueries({ queryKey: key });
                const current = queryClient.getQueryData<InfiniteData<MessagePage, string | null>>(key);
                const currentNewest = current?.pages[0]?.newestSequence ?? null;
                // Edits replace a branch, including the cursors for earlier
                // pages. Rebuild it through the infinite query with fresh cursors.
                if (historyRewritten || currentNewest === null) {
                  void refresh();
                  return;
                }
                void apiFetch<MessagePage>(`${path}?cursor=${currentNewest}&limit=${MESSAGE_WINDOW}`)
                  .then((delta) => {
                    const latest = queryClient.getQueryData<InfiniteData<MessagePage, string | null>>(key);
                    const head = latest?.pages[0];
                    if (delta.nextCursor || !head || head.newestSequence !== currentNewest ||
                      queryClient.getQueryState(key)?.fetchStatus !== "idle") return refresh();
                    if (delta.items.length === 0) return;
                    queryClient.setQueryData<InfiniteData<MessagePage, string | null>>(
                      key,
                      (existing) => {
                        if (!existing) return existing;
                        const merged: MessagePage = {
                          ...head,
                          items: [...head.items, ...delta.items],
                          newestSequence: delta.newestSequence ?? head.newestSequence,
                        };
                        const pages = [...existing.pages];
                        pages[0] = merged;
                        return { pages, pageParams: existing.pageParams };
                      },
                    );
                  })
                  .catch(refresh);
              }}
            />
          )
        ) : createMutation.isPending ? (
          <div className="agent-loading agent-loading-full">
            <LoaderCircle className="spin" size={18} aria-hidden /> Loading chat…
          </div>
        ) : (
          <div className="agent-chat-recovery">
            <MessageSquare size={22} aria-hidden />
            <strong>{conversationsUnavailable ? "Chat is unavailable right now" : "Start a new conversation"}</strong>
            {conversationsUnavailable ? <p>Try loading your conversations again.</p> : null}
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setError(null);
                if (conversationsUnavailable) {
                  void baseListQuery.refetch();
                } else {
                  void newConversation();
                }
              }}
            >
              {conversationsUnavailable ? "Try again" : "New chat"}
            </Button>
          </div>
        )}
      </div>

      <Dialog
        open={historyOpen}
        onOpenChange={(open) => {
          setHistoryOpen(open);
          if (!open) {
            setQuery("");
            if (archiveMutation.isError) archiveMutation.reset();
          }
        }}
      >
        <DialogPopup className="conversation-dialog">
          <DialogCloseButton />
          <div className="conversation-dialog-heading">
            <DialogTitle>Chat history</DialogTitle>
            <DialogDescription>Open an earlier conversation or search by title.</DialogDescription>
          </div>

          <div className="conversation-search">
            <Search size={15} aria-hidden />
            <input
              aria-label="Search conversations"
              placeholder="Search conversations"
              maxLength={200}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoFocus
            />
          </div>

          <div className="conversation-list conversation-dialog-list">
            {historyListQuery.isPending ? (
              <div className="conversation-dialog-empty">
                <LoaderCircle className="spin" size={16} aria-hidden /> Searching…
              </div>
            ) : historyUnavailable ? (
              <div className="conversation-dialog-empty">Unable to search conversations right now.</div>
            ) : historyConversations.length === 0 ? (
              <div className="conversation-dialog-empty">No conversations found.</div>
            ) : (
              historyConversations.map((conversation) => (
                <button
                  className={`conversation-item ${activeId === conversation.id ? "active" : ""}`}
                  type="button"
                  key={conversation.id}
                  onClick={() => {
                    setSelectedId(conversation.id);
                    setPrompt(undefined);
                    setQuery("");
                    setHistoryOpen(false);
                  }}
                >
                  <MessageSquare size={15} aria-hidden />
                  <span>
                    <strong>{conversation.title}</strong>
                    <small>{formatShortDateTime(conversation.updatedAt)}</small>
                  </span>
                </button>
              ))
            )}
          </div>

          {archiveMutation.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {apiErrorMessage(archiveMutation.error, "Unable to archive this conversation.")}
            </p>
          ) : null}
          <div className="conversation-dialog-footer">
            <Button variant="ghost" size="sm" type="button" onClick={() => { if (activeId) archiveMutation.mutate({ id: activeId }); }} disabled={!activeId || archiveMutation.isPending}>
              <Archive className="size-4" />
              Archive current chat
            </Button>
            <Button type="button" size="sm" onClick={() => void newConversation()} disabled={createMutation.isPending}>
              <SquarePen className="size-4" />
              New chat
            </Button>
          </div>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
