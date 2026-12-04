import { OUTBOX_DEAD_LETTER_MAX_ATTEMPTS } from "@robinhood-agent/config";
import { pool } from "../client.js";

interface OutboxEvent {
  id: string;
  topic: string;
  payload: unknown;
}

/** Leases one event immediately before dispatch. Only the current lease can acknowledge it. */
export async function replayOutboxBatch(input: {
  topics: readonly string[];
  includeTopics: boolean;
  limit: number;
  dispatch: (event: OutboxEvent) => Promise<void>;
}): Promise<{ processed: number; deadLettered: number; leaseLost: number }> {
  const counts = { processed: 0, deadLettered: 0, leaseLost: 0 };
  for (let i = 0; i < input.limit; i++) {
    const { rows: [event] } = await pool.query<OutboxEvent & { attempts: number; lease: string }>(`
      WITH candidate AS (
        SELECT id
        FROM outbox_events
        WHERE (topic = ANY($1::text[])) = $2::boolean
          AND available_at <= now()
          AND (status IN ('pending', 'failed') OR (status = 'processing' AND locked_at <= now() - interval '5 minutes'))
        ORDER BY available_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE outbox_events AS event
      SET status = 'processing', locked_at = now()
      FROM candidate
      WHERE event.id = candidate.id
      RETURNING event.id, event.topic, event.payload, event.attempts, event.locked_at::text AS lease
    `, [input.topics, input.includeTopics]);
    if (!event) break;

    const attempts = event.attempts + 1;
    try {
      await input.dispatch(event);
    } catch (error) {
      const dead = attempts >= OUTBOX_DEAD_LETTER_MAX_ATTEMPTS;
      const delayMs = Math.min(60_000, 5_000 * 2 ** (attempts - 1));
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1_000);
      const result = await pool.query(`
        UPDATE outbox_events
        SET status = $3, attempts = $4, last_error = $5, locked_at = NULL,
            available_at = CASE WHEN $6::boolean THEN available_at ELSE now() + $7 * interval '1 millisecond' END
        WHERE id = $1 AND status = 'processing' AND locked_at = $2::timestamptz
      `, [event.id, event.lease, dead ? "dead_lettered" : "failed", attempts, message, dead, delayMs]);
      if (!result.rowCount) counts.leaseLost++;
      else if (dead) counts.deadLettered++;
      continue;
    }
    const result = await pool.query(`
      UPDATE outbox_events
      SET status = 'processed', attempts = $3, processed_at = now(), locked_at = NULL, last_error = NULL
      WHERE id = $1 AND status = 'processing' AND locked_at = $2::timestamptz
    `, [event.id, event.lease, attempts]);
    if (result.rowCount) counts.processed++;
    else counts.leaseLost++;
  }
  return counts;
}
