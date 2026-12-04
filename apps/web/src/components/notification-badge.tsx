"use client";

import Link from "next/link";
import { Bell } from "lucide-react";
import { useIsTabFocused } from "@/lib/hooks";
import { useQueryKeys, useApiQuery } from "@/lib/api";

/**
 * Live unread-notification badge in the shell (§17.3 account menu). Polls
 * every minute only while the tab is focused and visible; TanStack Query
 * already pauses refetch intervals in background tabs, but this avoids the
 * interval churn entirely on hidden/backgrounded windows.
 */
export function NotificationBadge() {
  const queryKeys = useQueryKeys();
  const focused = useIsTabFocused();
  const { data } = useApiQuery<{ unread: number }>(queryKeys.notificationCount, "/api/notifications?view=count", {
    refetchInterval: focused ? 60_000 : false,
    staleTime: 30_000,
  });
  const unread = data?.unread ?? 0;

  return (
    <Link className="notification-badge" href="/settings#notifications" prefetch={false} aria-label={data ? `Notifications, ${unread} unread` : "Notifications"}>
      <Bell size={16} aria-hidden />
      {unread > 0 && <span className="count-pill">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}
