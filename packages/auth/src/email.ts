import { pool } from "@robinhood-agent/db";
import { outboxTopics } from "@robinhood-agent/queue";

type TransactionalEmailInput = {
  to: string;
  subject: string;
  text: string;
  expiresAt: Date;
};

/** Persist the message and its dispatch request atomically, without depending on Valkey. */
export async function enqueueTransactionalEmail(input: TransactionalEmailInput): Promise<void> {
  await pool.query(`
    WITH message AS (
      INSERT INTO email_messages ("to", subject, text, expires_at)
      SELECT $1, $2, $3, $4::timestamptz WHERE $4::timestamptz > clock_timestamp()
      RETURNING id
    )
    INSERT INTO outbox_events (topic, aggregate_type, aggregate_id, payload)
    SELECT $5, 'email_message', id, jsonb_build_object('messageId', id)
    FROM message
  `, [input.to, input.subject, input.text, input.expiresAt, outboxTopics.emailDeliveryRequested]).catch(() => {
    // Database diagnostics can include the inserted row, including the link.
    throw new Error("Could not enqueue transactional email");
  });
}

