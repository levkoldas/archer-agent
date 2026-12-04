import "server-only";

import { appendAuditEventTx, db, schema, withUserLock, type Transaction } from "@robinhood-agent/db";
import { DomainError, NotFound } from "@robinhood-agent/shared";
import { and, desc, eq, ne, sql } from "drizzle-orm";

export async function nonWalletSignInMethods(executor: typeof db | Transaction, userId: string) {
  const { rows: [methods] } = await executor.execute<{ hasCredential: boolean; hasPasskey: boolean }>(sql`
    select exists (
      select 1 from ${schema.account} where ${schema.account.userId} = ${userId}
      and ${schema.account.providerId} = 'credential' and ${schema.account.password} <> ''
    ) as "hasCredential", exists (
      select 1 from ${schema.passkey} where ${schema.passkey.userId} = ${userId}
    ) as "hasPasskey"
  `);
  if (!methods) throw new Error("Could not read account sign-in methods");
  return methods;
}

export function listPasskeys(userId: string) {
  return db.select({ id: schema.passkey.id, name: schema.passkey.name, createdAt: schema.passkey.createdAt })
    .from(schema.passkey).where(eq(schema.passkey.userId, userId))
    .orderBy(desc(schema.passkey.createdAt), desc(schema.passkey.id));
}

export async function removePasskey(input: { userId: string; id: string; currentSessionId: string; ipHash: string }) {
  await withUserLock(input.userId, async (tx) => {
    const [removed] = await tx.delete(schema.passkey)
      .where(and(eq(schema.passkey.userId, input.userId), eq(schema.passkey.id, input.id)))
      .returning({ id: schema.passkey.id });
    if (!removed) throw new NotFound();
    const { hasCredential, hasPasskey } = await nonWalletSignInMethods(tx, input.userId);
    if (!hasCredential && !hasPasskey) {
      const [wallet] = await tx.select({ id: schema.walletAddress.id }).from(schema.walletAddress)
        .where(eq(schema.walletAddress.userId, input.userId)).limit(1);
      if (!wallet) throw new DomainError("passkey_last_auth_method", "Add another sign-in method before removing your last passkey", 409);
    }
    await tx.delete(schema.session).where(and(eq(schema.session.userId, input.userId), ne(schema.session.id, input.currentSessionId)));
    await appendAuditEventTx(tx, {
      userId: input.userId,
      actorType: "user",
      eventType: "security.passkey_removed",
      entityType: "passkey",
      entityId: removed.id,
      summary: "Passkey removed",
      metadata: { ipHash: input.ipHash },
    });
  });
}
