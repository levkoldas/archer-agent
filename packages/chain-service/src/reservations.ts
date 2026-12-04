/**
 * Atomic spend reservation ledger (§16.7). Daily/session limits are enforced
 * by reserving spend inside the same database transaction that evaluates
 * policy — a check-then-execute without a reservation is not accepted because
 * two concurrent actions could each pass the same remaining-limit check.
 *
 * Reservations are created in the preparation transaction, committed when the
 * action executes, and released when the action is cancelled/rejected/expired.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";

type Db = typeof db;
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

type ReservationKind = "native" | "token";
type ReservationPeriod = "daily" | "session";

interface SpendReservation {
  kind: ReservationKind;
  token?: string;
  amountWei: string;
  period: ReservationPeriod;
  periodKey: string;
  sessionId?: string;
}

/** Reserve spend atomically inside the caller's transaction. */
export async function reserveSpend(
  tx: DbTx,
  userId: string,
  intentId: string,
  reservation: SpendReservation,
): Promise<void> {
  await tx.insert(schema.chainSpendReservation).values({
    userId,
    chainActionIntentId: intentId,
    kind: reservation.kind,
    ...(reservation.token ? { token: reservation.token } : {}),
    amountWei: reservation.amountWei,
    period: reservation.period,
    periodKey: reservation.periodKey,
    ...(reservation.sessionId ? { sessionId: reservation.sessionId } : {}),
    status: "active",
  });
}

/** Commit active reservations for an intent (called when the action executes). */
export async function commitSpendReservations(intentId: string, executor?: Db | DbTx): Promise<void> {
  const dbx = executor ?? db;
  await dbx
    .update(schema.chainSpendReservation)
    .set({ status: "committed" })
    .where(
      and(
        eq(schema.chainSpendReservation.chainActionIntentId, intentId),
        eq(schema.chainSpendReservation.status, "active"),
      ),
    );
}

/** Release active reservations for an intent (cancelled/rejected/expired). */
export async function releaseSpendReservations(
  intentId: string,
  releasedAt = new Date(),
  executor?: Db | DbTx,
): Promise<void> {
  const dbx = executor ?? db;
  await dbx
    .update(schema.chainSpendReservation)
    .set({ status: "released", releasedAt })
    .where(
      and(
        eq(schema.chainSpendReservation.chainActionIntentId, intentId),
        eq(schema.chainSpendReservation.status, "active"),
      ),
    );
}

/** Release active reservations for many intents in one statement. */
export async function releaseSpendReservationsForIntents(
  intentIds: readonly string[],
  releasedAt = new Date(),
  executor?: Db | DbTx,
): Promise<number> {
  const ids = [...new Set(intentIds.filter(Boolean))];
  if (ids.length === 0) return 0;
  const dbx = executor ?? db;
  const result = await dbx
    .update(schema.chainSpendReservation)
    .set({ status: "released", releasedAt })
    .where(
      and(
        inArray(schema.chainSpendReservation.chainActionIntentId, ids),
        sql`exists (
          select 1 from ${schema.chainActionIntent}
          where ${schema.chainActionIntent.id} = ${schema.chainSpendReservation.chainActionIntentId}
            and ${schema.chainActionIntent.status} in ('cancelled', 'expired', 'failed', 'reverted')
        )`,
        eq(schema.chainSpendReservation.status, "active"),
      ),
    );
  return result.rowCount ?? 0;
}

/** Sweep actual unreleased rows, oldest first, regardless of when their intents ended. */
export async function releaseTerminalSpendReservations(): Promise<number> {
  const result = await db.execute(sql`
    WITH candidates AS (
      SELECT reservation.id
      FROM chain_spend_reservations AS reservation
      JOIN chain_action_intents AS intent ON intent.id = reservation.chain_action_intent_id
      WHERE reservation.status = 'active' AND intent.status IN ('cancelled', 'expired', 'failed', 'reverted')
      ORDER BY reservation.id
      LIMIT 5000 FOR UPDATE OF reservation SKIP LOCKED
    )
    UPDATE chain_spend_reservations AS reservation
    SET status = 'released', released_at = statement_timestamp()
    FROM candidates
    WHERE reservation.id = candidates.id
  `);
  return result.rowCount ?? 0;
}

/** Total held or committed spend for a period, per token. */
export async function reservedSpendForPeriod(
  userId: string,
  period: ReservationPeriod,
  periodKey: string,
  executor?: Db | DbTx,
): Promise<{ native: bigint; tokens: Record<string, bigint> }> {
  const dbx = executor ?? db;
  const rows = await dbx
    .select({
      kind: schema.chainSpendReservation.kind,
      token: schema.chainSpendReservation.token,
      total: sql<string>`sum(${schema.chainSpendReservation.amountWei}::numeric)::text`,
    })
    .from(schema.chainSpendReservation)
    .where(
      and(
        eq(schema.chainSpendReservation.userId, userId),
        eq(schema.chainSpendReservation.period, period),
        eq(schema.chainSpendReservation.periodKey, periodKey),
        inArray(schema.chainSpendReservation.status, ["active", "committed"]),
      ),
    )
    .groupBy(schema.chainSpendReservation.kind, schema.chainSpendReservation.token);
  let native = 0n;
  const tokens: Record<string, bigint> = {};
  for (const row of rows) {
    const amount = BigInt(row.total);
    if (row.kind === "native") native += amount;
    else if (row.token) tokens[row.token.toLowerCase()] = (tokens[row.token.toLowerCase()] ?? 0n) + amount;
  }
  return { native, tokens };
}
