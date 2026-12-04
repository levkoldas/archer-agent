import { createHash } from "node:crypto";
import { db, remoteCredentialRotation } from "@robinhood-agent/db";
import { and, eq, isNull, lt } from "drizzle-orm";
import { A2aError } from "./errors.js";

/**
 * Staged credential rotation for A2A connections (C-05 applied to A2A): a
 * failed or canceled reconnect must never destroy the active credential.
 * Replacement is staged, validated, and atomically installed; the old
 * credential is revoked after commit.
 */

type A2aStagedRotationRow = typeof remoteCredentialRotation.$inferSelect;

function a2aRotationStateHash(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

export async function createA2aStagedRotation(input: {
  connectionId: string;
  userId: string;
  expectedConfigurationRevision: number;
  expectedAuthRevision?: number;
  issuer?: string;
  resource?: string;
  scopes?: string[];
  clientIdentity?: string;
  state?: string;
  encryptedTemporaryState?: string;
  ttlSeconds: number;
}): Promise<A2aStagedRotationRow> {
  const [row] = await db
    .insert(remoteCredentialRotation)
    .values({
      protocol: "a2a",
      connectionId: input.connectionId,
      userId: input.userId,
      expectedConfigurationRevision: input.expectedConfigurationRevision,
      ...(input.expectedAuthRevision !== undefined ? { expectedAuthRevision: input.expectedAuthRevision } : {}),
      ...(input.issuer ? { issuer: input.issuer } : {}),
      ...(input.resource ? { resource: input.resource } : {}),
      scopes: input.scopes ?? [],
      ...(input.clientIdentity ? { clientIdentity: input.clientIdentity } : {}),
      ...(input.state ? { stateHash: a2aRotationStateHash(input.state) } : {}),
      ...(input.encryptedTemporaryState ? { encryptedTemporaryState: input.encryptedTemporaryState } : {}),
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1_000),
      createdByUserId: input.userId,
    })
    .returning();
  if (!row) throw new A2aError("a2a_internal_error", { status: 500 });
  return row;
}

export async function findA2aStagedRotation(connectionId: string, state: string): Promise<A2aStagedRotationRow | undefined> {
  const [row] = await db
    .select()
    .from(remoteCredentialRotation)
    .where(
      and(
        eq(remoteCredentialRotation.protocol, "a2a"),
        eq(remoteCredentialRotation.connectionId, connectionId),
        eq(remoteCredentialRotation.stateHash, a2aRotationStateHash(state)),
        isNull(remoteCredentialRotation.activatedAt),
      ),
    )
    .limit(1);
  return row;
}

export async function markA2aStagedRotation(
  id: string,
  patch: Partial<Pick<A2aStagedRotationRow, "status" | "activatedAt" | "revokedAt" | "failureCode">>,
): Promise<void> {
  await db
    .update(remoteCredentialRotation)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(remoteCredentialRotation.id, id));
}

export async function expireA2aStagedRotations(): Promise<number> {
  const rows = await db
    .select({ id: remoteCredentialRotation.id })
    .from(remoteCredentialRotation)
    .where(
      and(
        eq(remoteCredentialRotation.protocol, "a2a"),
        eq(remoteCredentialRotation.status, "pending"),
        lt(remoteCredentialRotation.expiresAt, new Date()),
      ),
    );
  let expired = 0;
  for (const row of rows) {
    await db
      .update(remoteCredentialRotation)
      .set({ status: "expired", updatedAt: new Date() })
      .where(and(eq(remoteCredentialRotation.id, row.id), eq(remoteCredentialRotation.status, "pending")));
    expired += 1;
  }
  return expired;
}
