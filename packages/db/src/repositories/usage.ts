import { sql } from "drizzle-orm";
import { z } from "zod";
import { withTransaction } from "../transactions.js";

const usageDaySchema = z.iso.date().refine((day) => !day.startsWith("0000-"));

/** Refresh the scheduled UTC day and any earlier days with changed usage. */
export async function rollupUsageForDay(day: string): Promise<{ days: number; rows: number }> {
  const utcDay = usageDaySchema.parse(day);
  return withTransaction(async (tx) => {
    // Different scheduled days can refresh the same older day. Serialize rollups
    // before taking their snapshots, but leave markers held by writers pending.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('usage_daily'), 0)`);
    const { rows: dirtyDays } = await tx.execute<{ day: string }>(sql`
      WITH claimed AS MATERIALIZED (
        SELECT day
        FROM usage_rollup_dirty_days
        WHERE day <= ${utcDay}::date
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM usage_rollup_dirty_days AS dirty USING claimed
      WHERE dirty.day = claimed.day
      RETURNING dirty.day::text AS day
    `);
    const days = dirtyDays.map(({ day }) => day);

    // Take a new snapshot after claiming: every writer that committed before
    // the claim is visible, and later writes leave a marker for another rollup.
    const { rows: [result] } = await tx.execute<{ days: number; rows: number }>(sql`
      WITH days AS (
        SELECT ${utcDay}::date AS day
        UNION
        SELECT unnest(${sql.param(days)}::date[]) AS day
      ), totals AS (
        SELECT run.user_id, days.day, run.provider_id, run.model_id,
          coalesce(sum(run.input_tokens), 0) AS input_tokens,
          coalesce(sum(run.output_tokens), 0) AS output_tokens,
          coalesce(sum(run.reasoning_tokens), 0) AS reasoning_tokens,
          coalesce(sum(run.cached_input_tokens), 0) AS cached_input_tokens,
          count(*)::integer AS runs
        FROM days
        JOIN agent_runs AS run ON run.status = 'completed'
          AND run.created_at >= (days.day::timestamp AT TIME ZONE 'UTC')
          AND run.created_at < ((days.day + 1)::timestamp AT TIME ZONE 'UTC')
        GROUP BY run.user_id, days.day, run.provider_id, run.model_id
      ), removed AS (
        DELETE FROM usage_daily AS old USING days
        WHERE old.day = days.day AND NOT EXISTS (
          SELECT 1 FROM totals
          WHERE (totals.user_id, totals.day, totals.provider_id, totals.model_id) =
                (old.user_id, old.day, old.provider_id, old.model_id)
        )
      ), saved AS (
        INSERT INTO usage_daily AS old
          (user_id, day, provider_id, model_id, input_tokens, output_tokens, reasoning_tokens, cached_input_tokens, runs)
        SELECT user_id, day, provider_id, model_id, input_tokens, output_tokens, reasoning_tokens, cached_input_tokens, runs
        FROM totals
        ON CONFLICT (user_id, day, provider_id, model_id) DO UPDATE SET
          input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
          reasoning_tokens = excluded.reasoning_tokens, cached_input_tokens = excluded.cached_input_tokens,
          runs = excluded.runs
        WHERE (old.input_tokens, old.output_tokens, old.reasoning_tokens, old.cached_input_tokens, old.runs)
          IS DISTINCT FROM
          (excluded.input_tokens, excluded.output_tokens, excluded.reasoning_tokens, excluded.cached_input_tokens, excluded.runs)
      )
      SELECT (SELECT count(*)::integer FROM days) AS days, count(*)::integer AS rows FROM totals
    `);
    if (!result) throw new Error("Usage rollup returned no result");
    return result;
  });
}

