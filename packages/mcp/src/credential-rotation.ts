import { randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import { db, remoteCredentialRotation } from "@robinhood-agent/db";
import { and, eq, isNull, lt } from "drizzle-orm";
import { McpError } from "./errors.js";
import type { RemoteCredentialRotationRow } from "./repository.js";

/**
 * Staged credential rotation (C-05): a failed or canceled OAuth reconnect must
 * never destroy the active credential. The replacement credential is staged,
 * validated, and only then atomically installed; the old credential is
 * revoked after commit.
 */

export function rotationStateHash(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

export async function createStagedRotation(input: {
  protocol: "mcp" | "a2a";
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
  createdByUserId?: string;
}): Promise<RemoteCredentialRotationRow> {
  const [row] = await db
    .insert(remoteCredentialRotation)
    .values({
      protocol: input.protocol,
      connectionId: input.connectionId,
      userId: input.userId,
      expectedConfigurationRevision: input.expectedConfigurationRevision,
      ...(input.expectedAuthRevision !== undefined
        ? { expectedAuthRevision: input.expectedAuthRevision }
        : {}),
      ...(input.issuer ? { issuer: input.issuer } : {}),
      ...(input.resource ? { resource: input.resource } : {}),
      scopes: input.scopes ?? [],
      ...(input.clientIdentity ? { clientIdentity: input.clientIdentity } : {}),
      ...(input.state ? { stateHash: rotationStateHash(input.state) } : {}),
      ...(input.encryptedTemporaryState ? { encryptedTemporaryState: input.encryptedTemporaryState } : {}),
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1_000),
      createdByUserId: input.createdByUserId,
    })
    .returning();
  if (!row) throw new McpError("mcp_oauth_failed", { status: 500 });
  return row;
}

export async function findStagedRotation(connectionId: string, state: string): Promise<RemoteCredentialRotationRow | undefined> {
  const hash = rotationStateHash(state);
  const [row] = await db
    .select()
    .from(remoteCredentialRotation)
    .where(
      and(
        eq(remoteCredentialRotation.connectionId, connectionId),
        eq(remoteCredentialRotation.stateHash, hash),
        isNull(remoteCredentialRotation.activatedAt),
      ),
    )
    .limit(1);
  return row;
}

export async function markStagedRotation(
  id: string,
  patch: Partial<
    Pick<
      RemoteCredentialRotationRow,
      "status" | "activatedAt" | "revokedAt" | "failureCode" | "encryptedTemporaryState"
    >
  >,
): Promise<void> {
  await db
    .update(remoteCredentialRotation)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(remoteCredentialRotation.id, id));
}

export async function expireStagedRotations(protocol: "mcp" | "a2a"): Promise<number> {
  const now = new Date();
  const rows = await db
    .select({ id: remoteCredentialRotation.id })
    .from(remoteCredentialRotation)
    .where(
      and(
        eq(remoteCredentialRotation.protocol, protocol),
        eq(remoteCredentialRotation.status, "pending"),
        lt(remoteCredentialRotation.expiresAt, now),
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

export function randomOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

export function randomPkceVerifier(): string {
  return randomBytes(64).toString("base64url");
}
