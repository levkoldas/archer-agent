import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { DomainError } from "@robinhood-agent/shared";

export async function listChainSessions(userId: string) {
  return db
    .select({
      id: schema.chainSession.id,
      chainId: schema.chainSession.chainId,
      provider: schema.chainSession.provider,
      status: schema.chainSession.status,
      expiresAt: schema.chainSession.expiresAt,
      providerRevocationUnverified: sql<boolean>`${schema.chainSession.providerSessionId} is not null`,
    })
    .from(schema.chainSession)
    .where(eq(schema.chainSession.userId, userId))
    .orderBy(desc(schema.chainSession.createdAt), desc(schema.chainSession.id));
}

/**
 * Stop Archer from using this session without claiming that the provider
 * grant has ended. The available provider operation undelegates the whole
 * account, not one session, so this transition intentionally makes no RPC.
 */
export async function disableChainSession(userId: string, sessionId: string) {
  return db.transaction(async (tx) => {
    const scope = and(eq(schema.chainSession.id, sessionId), eq(schema.chainSession.userId, userId));
    const columns = { providerSessionId: schema.chainSession.providerSessionId };
    const [updated] = await tx
      .update(schema.chainSession)
      .set({ status: "revocation_failed", revokedAt: null })
      .where(and(scope, inArray(schema.chainSession.status, ["active", "revocation_pending"])))
      .returning(columns);
    if (updated) {
      await tx.insert(schema.auditEvent).values({
        userId,
        actorType: "user",
        eventType: "chain.session.disabled_locally",
        entityType: "chain_session",
        entityId: sessionId,
        metadataRedacted: { providerRevocationUnverified: updated.providerSessionId !== null },
      });
    }
    const session = updated ?? (await tx.select(columns).from(schema.chainSession).where(scope).limit(1))[0];
    if (!session) throw new DomainError("chain_session_not_found", "Chain session does not exist", 404);
    return { disabled: true, providerRevocationUnverified: session.providerSessionId !== null };
  });
}
