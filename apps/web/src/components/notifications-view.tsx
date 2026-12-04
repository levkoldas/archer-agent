"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { NotificationInbox } from "@robinhood-agent/db";
import { RefreshCw } from "lucide-react";
import { apiErrorMessage, apiFetch, useQueryKeys, useApiMutation } from "@/lib/api";
import { formatDateTime } from "@/lib/datetime";

export function NotificationsView() {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const { data, error, isPending, isFetching, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery({
    queryKey: queryKeys.notifications,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      apiFetch<NotificationInbox>(pageParam ? `/api/notifications?before=${encodeURIComponent(pageParam)}` : "/api/notifications", { signal }),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    staleTime: 30_000,
  });
  const notifications = data?.pages.flatMap((page) => page.notifications) ?? [];
  const unread = data?.pages[0]?.unread ?? 0;

  async function refresh() {
    const filter = { queryKey: queryKeys.notifications };
    await queryClient.cancelQueries(filter);
    await queryClient.invalidateQueries(filter);
  }

  const markReadMutation = useApiMutation<void, { status: "read" }>("/api/notifications", "PATCH", {
    invalidates: [],
    onSuccess: refresh,
  });

  return (
    <article className="data-panel" id="notifications" aria-label="Notifications">
      <div className="panel-heading">
        <span>
          Notifications {data && <span className={unread ? "status-chip warn" : "status-chip"}>{unread} unread</span>}
        </span>
        <div className="panel-actions">
          <button className="text-button" type="button" onClick={() => markReadMutation.mutate({ status: "read" })} disabled={unread === 0 || markReadMutation.isPending}>
            Mark all read
          </button>
          <button className="text-button" type="button" disabled={isFetching} onClick={() => void refresh()}>
            <RefreshCw size={13} />
            Refresh
          </button>
        </div>
      </div>
      {isPending && <p className="inline-notice">Loading notifications…</p>}
      {error && <p className="inline-notice" role="alert">{apiErrorMessage(error, "Unable to load notifications.")}</p>}
      {markReadMutation.error && (
        <p className="inline-notice" role="alert">{apiErrorMessage(markReadMutation.error, "Unable to mark notifications read.")}</p>
      )}
      {data && notifications.length === 0 && (
        <div className="empty-panel compact">
          <strong>No notifications</strong>
          <p>Approval, automation, and security events appear here.</p>
        </div>
      )}
      {notifications.map((item) => (
        <div className={`notification-item ${item.status === "unread" ? "unread" : ""}`} key={item.id}>
          <strong>{item.title}</strong>
          <p>{item.body}</p>
          <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
        </div>
      ))}
      {hasNextPage && (
        <button className="text-button" type="button" onClick={() => void fetchNextPage()} disabled={isFetching || markReadMutation.isPending}>
          {isFetchingNextPage ? "Loading older notifications…" : "Load older notifications"}
        </button>
      )}
    </article>
  );
}
