import { and, eq, sql } from "drizzle-orm";
import { db } from "../client.js";
import * as schema from "../schema/index.js";
import type { Transaction } from "../transactions.js";

const notification = schema.notification;
type NotificationItem = Pick<typeof notification.$inferSelect, "id" | "status" | "title" | "body"> & { createdAt: string };
export type NotificationInbox = { notifications: NotificationItem[]; unread: number; nextCursor: string | null };

// Customer-facing notices never copy internal errors, credentials, or audit payloads.
const notices = {
  trade_approval: {
    title: "Brokerage order prepared for review",
    body: "Open Orders & approvals to review the order before approving it.",
  },
  cancel_approval: {
    title: "Order cancellation prepared for review",
    body: "Open Orders & approvals to review the cancellation before approving it.",
  },
  chain_approval: {
    title: "Onchain action prepared for review",
    body: "Review the action and check its current status before approving or signing it.",
  },
  automation_triggered: {
    title: "Automation triggered",
    body: "An automation prepared a trade. Check Orders & approvals for its current status.",
  },
  wallet_linked: {
    title: "Wallet linked",
    body: "A wallet was linked to your account. Review your sign-in methods in Settings if you did not make this change.",
  },
  wallet_unlinked: {
    title: "Wallet unlinked",
    body: "A wallet was removed from your account. Review your sign-in methods in Settings if you did not make this change.",
  },
} as const;

export async function writeNotification(tx: Transaction, userId: string, type: keyof typeof notices): Promise<void> {
  await tx.insert(notification).values({ userId, type, ...notices[type] });
}

const pageSize = 50;

/** Use the owned row as the exact (timestamp, UUID) cursor, without a JS date round-trip. */
export async function getNotificationInbox(userId: string, before?: string): Promise<NotificationInbox | null> {
  const { rows: [inbox] } = await db.execute<{
    notifications: NotificationItem[];
    unread: number;
    validCursor: boolean;
  }>(sql`
    ${before === undefined ? sql`` : sql`
      WITH anchor AS (
        SELECT created_at, id FROM ${notification} WHERE user_id = ${userId} AND id = ${before}::uuid
      )
    `}
    SELECT
      ${before === undefined ? sql`true` : sql`exists(SELECT 1 FROM anchor)`} AS "validCursor",
      (SELECT count(*)::integer FROM ${notification} WHERE user_id = ${userId} AND status = 'unread') AS unread,
      coalesce((
        SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent."createdAt" DESC, recent.id DESC)
        FROM (
          SELECT id, status, title, body, created_at AS "createdAt"
          FROM ${notification}
          WHERE user_id = ${userId} AND status <> 'dismissed'
            ${before === undefined ? sql`` : sql`AND (created_at, id) < (SELECT created_at, id FROM anchor)`}
          ORDER BY created_at DESC, id DESC
          LIMIT ${pageSize + 1}
        ) AS recent
      ), '[]'::jsonb) AS notifications
  `);
  if (!inbox) throw new Error("Notification inbox query returned no row");
  if (!inbox.validCursor) return null;
  const { notifications, unread } = inbox;
  const hasMore = notifications.length > pageSize;
  if (hasMore) notifications.pop();
  return { notifications, unread, nextCursor: hasMore ? notifications[pageSize - 1]!.id : null };
}

export async function markAllNotificationsRead(userId: string): Promise<void> {
  await db
    .update(notification)
    .set({ status: "read", readAt: sql`now()` })
    .where(and(eq(notification.userId, userId), eq(notification.status, "unread")));
}

export async function unreadCount(userId: string): Promise<number> {
  return db.$count(
    notification,
    and(eq(notification.userId, userId), eq(notification.status, "unread")),
  );
}
