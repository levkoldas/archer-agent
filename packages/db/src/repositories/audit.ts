import { db } from "../client.js";
import * as schema from "../schema/index.js";
import type { Transaction } from "../transactions.js";

type AuditInput = {
  userId?: string;
  actorType: "user" | "agent" | "worker" | "system";
  actorId?: string;
  eventType: string;
  entityType?: string;
  entityId?: string;
  requestId?: string;
  runId?: string;
  summary?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
};

/**
 * Append an immutable audit row. Application roles have INSERT/SELECT only on
 * audit_events; retention runs under a separate maintenance role (§14.4).
 */
export async function appendAuditEvent(input: AuditInput): Promise<void> {
  await db.insert(schema.auditEvent).values({
    userId: input.userId ?? null,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    eventType: input.eventType,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    requestId: input.requestId ?? null,
    runId: input.runId ?? null,
    summary: input.summary ?? null,
    metadataRedacted: input.metadata ?? {},
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
  });
}

export async function appendAuditEventTx(tx: Transaction, input: AuditInput): Promise<void> {
  await tx.insert(schema.auditEvent).values({
    userId: input.userId ?? null,
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    eventType: input.eventType,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    requestId: input.requestId ?? null,
    runId: input.runId ?? null,
    summary: input.summary ?? null,
    metadataRedacted: input.metadata ?? {},
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
  });
}

