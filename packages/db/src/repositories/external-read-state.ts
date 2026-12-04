import { and, eq, sql, ne, asc } from "drizzle-orm";
import { z } from "zod";
import { db } from "../client.js";
import { externalReadMutation, externalReadRevision } from "../schema/external-read-state.js";
import { auditEvent } from "../schema/core.js";
import type { Transaction } from "../transactions.js";

export const externalReadScopeSchema = z.object({ kind: z.enum(["broker_connection", "chain_registry", "dex_projection"]), id: z.string().min(1).max(256) }).strict();
export type ExternalReadScope = z.infer<typeof externalReadScopeSchema>;
type Executor = Transaction | typeof db;

/** Caller must first establish that the authorized domain object exists. DB errors never become zero. */
export async function readExternalRevision(scope: ExternalReadScope, tx: Executor = db): Promise<string> {
  externalReadScopeSchema.parse(scope);
  const [row] = await tx.select({ revision: externalReadRevision.revision }).from(externalReadRevision).where(and(eq(externalReadRevision.scopeKind, scope.kind), eq(externalReadRevision.scopeId, scope.id)));
  return (row?.revision ?? 0n).toString();
}
export async function advanceExternalRevision(scope: ExternalReadScope, tx: Executor = db): Promise<string> {
  externalReadScopeSchema.parse(scope);
  const [row] = await tx.insert(externalReadRevision).values({ scopeKind: scope.kind, scopeId: scope.id, revision: 1n }).onConflictDoUpdate({ target: [externalReadRevision.scopeKind, externalReadRevision.scopeId], set: { revision: sql`${externalReadRevision.revision} + 1`, updatedAt: new Date() } }).returning();
  if (!row) throw new Error("Read revision write failed");
  return row.revision.toString();
}
/** One statement observes fence state and revision in the same database snapshot. */
export async function readBrokerReadState(connectionId: string, tx: Executor = db) {
  const result = await tx.execute<{ revision: string; mutation: boolean }>(sql`
    select coalesce((select revision::text from external_read_revisions where scope_kind = 'broker_connection' and scope_id = ${connectionId}), '0') as revision,
      exists(select 1 from external_read_mutations where connection_id = ${connectionId}::uuid and state <> 'settled') as mutation
  `);
  const row = result.rows[0];
  if (!row) throw new Error("Broker read state unavailable");
  return row;
}
export async function openExternalReadMutation(tx: Transaction, connectionId: string, operationReference: string, operationType: string) {
  const [row] = await tx.insert(externalReadMutation).values({ connectionId, operationReference, operationType }).onConflictDoNothing({ target: externalReadMutation.operationReference }).returning();
  if (!row) throw new Error("External mutation already fenced; reconcile its existing outcome");
  await advanceExternalRevision({ kind: "broker_connection", id: connectionId }, tx);
  return row;
}
export async function finishExternalReadMutation(tx: Transaction, operationReference: string, state: "ambiguous" | "settled") {
  const reference = eq(externalReadMutation.operationReference, operationReference);
  const [row] = await tx.update(externalReadMutation)
    .set({ state, updatedAt: new Date() })
    .where(state === "ambiguous" ? and(reference, ne(externalReadMutation.state, "settled")) : reference)
    .returning({ connectionId: externalReadMutation.connectionId });
  if (!row) {
    const [marker] = await tx.select({ id: externalReadMutation.id }).from(externalReadMutation).where(reference);
    if (!marker) throw new Error("External mutation fence is missing");
    // A late ambiguous result cannot reopen a fence already settled by readback.
    return;
  }
  await advanceExternalRevision({ kind: "broker_connection", id: row.connectionId }, tx);
}
export async function externalReadMutationDiagnostics(tx: Executor = db) {
  const result = await tx.execute<{ count: string; oldestAgeSeconds: string | null }>(sql`select count(*)::text as count, extract(epoch from now() - min(created_at))::text as "oldestAgeSeconds" from external_read_mutations where state <> 'settled'`);
  return result.rows[0];
}

/** Bounded operator recovery, never a time-based clearance or side-effect retry. */
export async function listUnresolvedExternalReadMutations(tx: Executor = db) {
  return tx.select().from(externalReadMutation).where(ne(externalReadMutation.state, "settled")).orderBy(asc(externalReadMutation.createdAt), asc(externalReadMutation.id)).limit(100);
}
export async function settleReadbackMutation(operationReference: string, evidence: string) {
  const note = z.string().trim().min(20).max(2000).parse(evidence);
  if (!operationReference.startsWith("broker-wrapper:")) throw new Error("Financial attempts must use trade reconciliation");
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${operationReference}, 0))`);
    const [marker] = await tx.select({ id: externalReadMutation.id, state: externalReadMutation.state })
      .from(externalReadMutation)
      .where(eq(externalReadMutation.operationReference, operationReference))
      .for("update");
    if (!marker || marker.state === "settled") throw new Error("Unresolved readback marker not found");
    await finishExternalReadMutation(tx, operationReference, "settled");
    await tx.insert(auditEvent).values({ actorType: "worker", eventType: "external_read.operator_readback", entityType: "external_read_mutation", entityId: marker.id, metadataRedacted: { evidence: note } });
  });
}
