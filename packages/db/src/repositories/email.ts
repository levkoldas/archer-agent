import { and, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { db, pool } from "../client.js";
import { emailMessage } from "../schema/core.js";

export const EMAIL_DELIVERY_MAX_ATTEMPTS = 5;

const now = sql`statement_timestamp()`;
const linkExpired = lte(emailMessage.expiresAt, now);
const expiredError = "Email link expired before delivery";

/** Reserve a single SMTP attempt before reading the message body. */
export async function claimEmailMessageForDelivery(messageId: string) {
  const { rows: [claimed] } = await pool.query<{
    status: "sending" | "expired";
    to: string;
    subject: string;
    text: string;
    attempt: number;
    remainingLifetimeMs: number;
  }>(`
    WITH candidate AS MATERIALIZED (
      SELECT id, expires_at FROM email_messages
      WHERE id = $1 AND status = 'pending' AND attempts < $3
      FOR UPDATE
    ), claim AS MATERIALIZED (
      SELECT id, expires_at, clock_timestamp() AS claimed_at FROM candidate
    )
    UPDATE email_messages AS message
    SET status = CASE WHEN claim.expires_at <= claim.claimed_at THEN 'expired' ELSE 'sending' END::email_message_status,
        attempts = message.attempts + CASE WHEN claim.expires_at <= claim.claimed_at THEN 0 ELSE 1 END,
        delivery_started_at = CASE WHEN claim.expires_at > claim.claimed_at THEN claim.claimed_at END,
        last_error = CASE WHEN claim.expires_at <= claim.claimed_at THEN $2 ELSE message.last_error END,
        text = CASE WHEN claim.expires_at <= claim.claimed_at THEN '' ELSE message.text END
    FROM claim
    WHERE message.id = claim.id
    RETURNING message.status, message."to", message.subject, message.text, message.attempts AS attempt,
              (extract(epoch FROM claim.expires_at - claim.claimed_at) * 1000)::double precision AS "remainingLifetimeMs"
  `, [messageId, expiredError, EMAIL_DELIVERY_MAX_ATTEMPTS]).catch(() => {
    throw new Error("Could not claim email delivery");
  });
  return claimed?.status === "sending" ? claimed : undefined;
}

type DeliveryOutcome =
  | { status: "sent" }
  | { status: "pending" | "failed" | "delivery_unknown"; error: string };

/** Only the matching attempt can make a message retryable or settle a known SMTP result. */
export async function finishEmailDelivery(messageId: string, attempt: number, outcome: DeliveryOutcome) {
  const [result] = await db.update(emailMessage).set({
    status: outcome.status === "pending"
      ? sql`case when ${linkExpired} then 'expired'::email_message_status else 'pending'::email_message_status end`
      : outcome.status,
    deliveryStartedAt: null,
    deliveredAt: outcome.status === "sent" ? sql`clock_timestamp()` : null,
    lastError: outcome.status === "pending"
      ? sql`case when ${linkExpired} then ${expiredError} else ${outcome.error} end`
      : "error" in outcome ? outcome.error : null,
    text: outcome.status === "pending" ? sql`case when ${linkExpired} then '' else ${emailMessage.text} end` : "",
  }).where(and(
    eq(emailMessage.id, messageId),
    // A late acknowledgement can resolve uncertainty, but cannot reopen the claim.
    inArray(emailMessage.status, outcome.status === "sent" ? ["sending", "delivery_unknown"] : ["sending"]),
    eq(emailMessage.attempts, attempt),
  )).returning({ status: emailMessage.status }).catch(() => {
    throw new Error("Could not record email delivery outcome");
  });
  return result?.status;
}

/** Unsent links expire; interrupted SMTP attempts never become sendable again. */
export async function sweepEmailMessages() {
  return db.transaction(async (tx) => {
    const expired = await tx.update(emailMessage)
      .set({ status: "expired", text: "", lastError: expiredError })
      .where(and(eq(emailMessage.status, "pending"), linkExpired));
    // The transport has a 60-second end-to-end deadline. The extra minute also
    // allows the worker to record a known response before closing the claim.
    const unknown = await tx.update(emailMessage)
      .set({
        status: "delivery_unknown",
        deliveryStartedAt: null,
        text: "",
        lastError: "SMTP acceptance was not recorded",
      })
      .where(and(eq(emailMessage.status, "sending"), lte(emailMessage.deliveryStartedAt, sql`statement_timestamp() - interval '2 minutes'`)));
    const pruned = await tx.delete(emailMessage).where(and(
      lt(emailMessage.createdAt, sql`statement_timestamp() - interval '30 days'`),
      inArray(emailMessage.status, ["sent", "failed", "expired", "delivery_unknown"]),
    ));
    return { expired: expired.rowCount ?? 0, unknown: unknown.rowCount ?? 0, pruned: pruned.rowCount ?? 0 };
  }).catch(() => {
    throw new Error("Could not sweep email delivery state");
  });
}
