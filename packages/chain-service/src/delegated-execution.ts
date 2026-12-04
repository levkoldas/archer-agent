import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { releaseSpendReservations } from "./reservations.js";

/**
 * Drain legacy delegated execution requests without starting a submission.
 * A recorded or potentially submitted attempt belongs to reconciliation.
 */
export async function rejectUnstartedDelegatedAction(userId: string, intentId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chain-intent:${intentId}`}, 0))`);
    const now = new Date();
    const [intent] = await tx
      .update(schema.chainActionIntent)
      .set({
        status: "failed",
        errorCode: "chain_session_unavailable",
        errorMessage: "Delegated wallet execution is unavailable. Prepare a new action to sign with your wallet.",
        updatedAt: now,
      })
      .where(and(
        eq(schema.chainActionIntent.id, intentId),
        eq(schema.chainActionIntent.userId, userId),
        eq(schema.chainActionIntent.executionMode, "delegated_session"),
        inArray(schema.chainActionIntent.status, ["approved", "awaiting_wallet_signature"]),
        notExists(tx
          .select({ id: schema.chainExecutionAttempt.id })
          .from(schema.chainExecutionAttempt)
          .where(and(
            eq(schema.chainExecutionAttempt.chainActionIntentId, intentId),
            inArray(schema.chainExecutionAttempt.result, ["pending", "ambiguous", "accepted"]),
          ))),
      ))
      .returning({ id: schema.chainActionIntent.id });
    if (!intent) return;
    await releaseSpendReservations(intentId, now, tx);
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "system",
      eventType: "chain.intent.execution_unavailable",
      entityType: "chain_action_intent",
      entityId: intentId,
      metadataRedacted: { executionMode: "delegated_session" },
    });
  });
}
