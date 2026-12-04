import { randomBytes } from "node:crypto";
import { and, asc, count, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import {
  agentRunMcpConnection,
  db,
  mcpConnection,
  mcpConnectionTool,
  type oauthClientIdentity,
  type remoteCredentialRotation,
} from "@robinhood-agent/db";
import { McpError } from "./errors.js";
import { invalidateDiscoveryCache } from "./discovery-cache.js";
import type { McpToolDefinition, ToolFingerprintSet } from "./schemas.js";
import type { ToolPolicyDecision } from "./tool-policy.js";

export type McpConnectionRow = typeof mcpConnection.$inferSelect;
export type McpConnectionToolRow = typeof mcpConnectionTool.$inferSelect;
export type McpRunSnapshotRow = typeof agentRunMcpConnection.$inferSelect;
export type OAuthClientIdentityRow = typeof oauthClientIdentity.$inferSelect;
export type NewOAuthClientIdentity = typeof oauthClientIdentity.$inferInsert;
export type RemoteCredentialRotationRow = typeof remoteCredentialRotation.$inferSelect;
type NewMcpConnection = Omit<
  typeof mcpConnection.$inferInsert,
  "createdAt" | "updatedAt" | "configurationRevision"
>;

export function publicConnection(row: McpConnectionRow) {
  const endpoint = new URL(row.endpointUrl);
  endpoint.search = "";
  endpoint.hash = "";
  return {
    id: row.id,
    source: row.source,
    catalogKey: row.catalogKey,
    catalogRevision: row.catalogRevision,
    displayName: row.label,
    endpointUrl: endpoint.href,
    endpointOrigin: row.endpointOrigin,
    transport: row.transport,
    authType: row.authType,
    authHeaderName: typeof row.authConfig["headerName"] === "string" ? row.authConfig["headerName"] : null,
    oauthIssuer: typeof row.authConfig["issuer"] === "string" ? row.authConfig["issuer"] : null,
    oauthScopes: Array.isArray(row.authConfig["scopes"])
      ? row.authConfig["scopes"].filter((scope): scope is string => typeof scope === "string")
      : [],
    enabled: row.enabled,
    status: row.status,
    configurationRevision: row.configurationRevision,
    serverName: row.serverName,
    serverVersion: row.serverVersion,
    protocolVersion: row.protocolVersion,
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
    lastDiscoveredAt: row.lastDiscoveredAt?.toISOString() ?? null,
    lastHealthyAt: row.lastHealthyAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    lastErrorCode: row.lastErrorCode,
    lastErrorPhase: row.lastErrorPhase,
    lastErrorHttpStatus: row.lastErrorHttpStatus,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    credentialConfigured: row.authType === "none" || Boolean(row.encryptedCredentialEnvelope),
    credentialUpdatedAt: row.credentialUpdatedAt?.toISOString() ?? null,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function countConnections(userId: string): Promise<{ saved: number; enabled: number }> {
  const rows = await db
    .select({ saved: count(), enabled: sql<number>`count(*) filter (where ${mcpConnection.enabled})::int` })
    .from(mcpConnection)
    .where(and(eq(mcpConnection.userId, userId), isNull(mcpConnection.deletedAt)));
  return {
    saved: Number(rows[0]?.saved ?? 0),
    enabled: Number(rows[0]?.enabled ?? 0),
  };
}

export async function insertConnection(input: NewMcpConnection, savedLimit?: number): Promise<McpConnectionRow> {
  try {
    const row =
      savedLimit === undefined
        ? (await db.insert(mcpConnection).values(input).returning())[0]
        : await db.transaction(async (tx) => {
            await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.userId}, 0))`);
            const [counts] = await tx
              .select({ saved: count() })
              .from(mcpConnection)
              .where(and(eq(mcpConnection.userId, input.userId), isNull(mcpConnection.deletedAt)));
            if (Number(counts?.saved ?? 0) >= savedLimit) {
              throw new McpError("mcp_connection_limit", { status: 409 });
            }
            return (await tx.insert(mcpConnection).values(input).returning())[0];
          });
    if (!row) throw new Error("MCP connection insert returned no row");
    return row;
  } catch (error) {
    if (error instanceof Error && /unique|duplicate/i.test(error.message)) {
      throw new McpError("mcp_duplicate_connection", { status: 409, cause: error });
    }
    throw error;
  }
}

export async function listConnections(userId: string): Promise<McpConnectionRow[]> {
  return db
    .select()
    .from(mcpConnection)
    .where(and(eq(mcpConnection.userId, userId), isNull(mcpConnection.deletedAt)))
    .orderBy(asc(mcpConnection.createdAt));
}

/** Aggregate per-connection counts in ONE query (C-17): list views never load
 *  per-connection tool manifests. Full tools are loaded only for detail/review. */
export async function listConnectionsWithCounts(userId: string): Promise<
  (McpConnectionRow & {
    discoveredToolCount: number;
    eligibleReadToolCount: number;
    approvedReadToolCount: number;
    changedToolCount: number;
  })[]
> {
  const rows = await db
    .select({
      connection: mcpConnection,
      discoveredToolCount: sql<number>`count(*) filter (where ${mcpConnectionTool.discoveredFingerprint} is not null and ${mcpConnectionTool.removedAt} is null)::int`,
      eligibleReadToolCount: sql<number>`count(*) filter (where ${mcpConnectionTool.risk} = 'read' and ${mcpConnectionTool.permission} <> 'blocked' and ${mcpConnectionTool.removedAt} is null and ${mcpConnectionTool.discoveredFingerprint} is not null)::int`,
      approvedReadToolCount: sql<number>`count(*) filter (where ${mcpConnectionTool.enabled} and ${mcpConnectionTool.permission} = 'allow_read' and ${mcpConnectionTool.risk} = 'read' and ${mcpConnectionTool.driftStatus} = 'approved' and ${mcpConnectionTool.removedAt} is null and ${mcpConnectionTool.approvedFingerprint} = ${mcpConnectionTool.discoveredFingerprint})::int`,
      changedToolCount: sql<number>`count(*) filter (where ${mcpConnectionTool.driftStatus} = 'changed' or ${mcpConnectionTool.driftStatus} = 'unreviewed' or ${mcpConnectionTool.driftStatus} = 'removed')::int`,
    })
    .from(mcpConnection)
    .leftJoin(mcpConnectionTool, eq(mcpConnectionTool.connectionId, mcpConnection.id))
    .where(and(eq(mcpConnection.userId, userId), isNull(mcpConnection.deletedAt)))
    .groupBy(mcpConnection.id)
    .orderBy(asc(mcpConnection.createdAt));
  return rows.map((row) => ({ ...row.connection, ...row }));
}

export async function listEnabledConnections(userId: string): Promise<McpConnectionRow[]> {
  return db
    .select()
    .from(mcpConnection)
    .where(
      and(
        eq(mcpConnection.userId, userId),
        eq(mcpConnection.enabled, true),
        eq(mcpConnection.status, "connected"),
        isNull(mcpConnection.deletedAt),
      ),
    )
    .orderBy(asc(mcpConnection.createdAt));
}

export async function getConnection(userId: string, connectionId: string): Promise<McpConnectionRow> {
  const [row] = await db
    .select()
    .from(mcpConnection)
    .where(and(eq(mcpConnection.id, connectionId), eq(mcpConnection.userId, userId), isNull(mcpConnection.deletedAt)))
    .limit(1);
  if (!row) throw new McpError("mcp_server_unavailable", { status: 404 });
  return row;
}

/** Resolve many connections by id in one query (N+1 fix for run-context
 * snapshot restoration, which previously awaited one SELECT per connection
 * sequentially before MCP sessions could start initializing). */
export async function getConnectionsByIds(
  connectionIds: readonly string[],
): Promise<Map<string, McpConnectionRow>> {
  const ids = [...new Set(connectionIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(mcpConnection).where(inArray(mcpConnection.id, ids));
  return new Map(rows.map((row) => [row.id, row]));
}

export async function getConnectionByCatalogKey(
  userId: string,
  catalogKey: string,
): Promise<McpConnectionRow | undefined> {
  return (
    await db
      .select()
      .from(mcpConnection)
      .where(and(eq(mcpConnection.userId, userId), eq(mcpConnection.catalogKey, catalogKey)))
      .limit(1)
  )[0];
}

/** Re-read the authoritative connection and tool rows immediately before an
 * external call. Run snapshots define the maximum surface for a run, while
 * this check lets disable, revocation, and drift take effect immediately. */
export async function getRuntimeToolAuthorization(
  connectionId: string,
  toolName: string,
): Promise<{ connection: McpConnectionRow; tool: McpConnectionToolRow } | undefined> {
  const [row] = await db
    .select({ connection: mcpConnection, tool: mcpConnectionTool })
    .from(mcpConnection)
    .innerJoin(mcpConnectionTool, eq(mcpConnectionTool.connectionId, mcpConnection.id))
    .where(
      and(
        eq(mcpConnection.id, connectionId),
        eq(mcpConnectionTool.toolName, toolName),
        isNull(mcpConnection.deletedAt),
      ),
    )
    .limit(1);
  return row;
}

async function updateConnectionCasResult(
  row: McpConnectionRow,
  patch: Partial<typeof mcpConnection.$inferInsert>,
  enabledLimit?: number,
  incrementRevision = true,
): Promise<{ updated: McpConnectionRow; previous: McpConnectionRow }> {
  const result = await db.transaction(async (tx) => {
    // User lock precedes connection lock everywhere both are needed, avoiding
    // deadlocks while making the enabled-count ceiling atomic.
    if (patch.enabled === true) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.userId}, 0))`);
    }
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.id}, 0))`);
    const [current] = await tx.select().from(mcpConnection).where(eq(mcpConnection.id, row.id)).limit(1).for("update");
    if (
      !current ||
      current.deletedAt ||
      current.userId !== row.userId ||
      current.configurationRevision !== row.configurationRevision
    ) {
      return null;
    }
    if (patch.enabled === true) {
      if (current.status !== "connected") {
        const code =
          current.status === "needs_review"
            ? "mcp_tool_changed"
            : current.status === "unhealthy" || current.status === "error"
              ? "mcp_server_unavailable"
              : "mcp_auth_required";
        throw new McpError(code, { status: 409 });
      }
      const [approvedRead] = await tx
        .select({ id: mcpConnectionTool.id })
        .from(mcpConnectionTool)
        .where(
          and(
            eq(mcpConnectionTool.connectionId, current.id),
            eq(mcpConnectionTool.enabled, true),
            eq(mcpConnectionTool.permission, "allow_read"),
            eq(mcpConnectionTool.risk, "read"),
            eq(mcpConnectionTool.driftStatus, "approved"),
            eq(mcpConnectionTool.approvedFingerprint, mcpConnectionTool.discoveredFingerprint),
            isNull(mcpConnectionTool.removedAt),
          ),
        )
        .limit(1);
      if (!approvedRead) {
        const [eligibleRead] = await tx
        .select({ id: mcpConnectionTool.id })
          .from(mcpConnectionTool)
          .where(
            and(
              eq(mcpConnectionTool.connectionId, current.id),
              eq(mcpConnectionTool.risk, "read"),
              isNull(mcpConnectionTool.removedAt),
            ),
          )
          .limit(1);
        throw new McpError(eligibleRead ? "mcp_tool_not_approved" : "mcp_no_eligible_tools", { status: 409 });
      }
    }
    const maximumEnabled = patch.enabled === true && !current.enabled ? enabledLimit : undefined;
    if (maximumEnabled !== undefined) {
      const [counts] = await tx
        .select({ enabled: sql<number>`count(*) filter (where ${mcpConnection.enabled})::int` })
        .from(mcpConnection)
        .where(and(eq(mcpConnection.userId, row.userId), isNull(mcpConnection.deletedAt)));
      if (Number(counts?.enabled ?? 0) >= maximumEnabled) {
        throw new McpError("mcp_enabled_limit", { status: 409 });
      }
    }
    const updated = (
      await tx
        .update(mcpConnection)
        .set({
          ...patch,
          configurationRevision: current.configurationRevision + (incrementRevision ? 1 : 0),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(mcpConnection.id, row.id),
            eq(mcpConnection.configurationRevision, current.configurationRevision),
            isNull(mcpConnection.deletedAt),
          ),
        )
        .returning()
    )[0];
    return updated ? { updated, previous: current } : null;
  });
  if (!result) throw new McpError("mcp_tool_changed", { status: 409 });
  if (incrementRevision) await invalidateDiscoveryCache(row.id);
  return result;
}

export async function updateConnectionCas(
  row: McpConnectionRow,
  patch: Partial<typeof mcpConnection.$inferInsert>,
  enabledLimit?: number,
  incrementRevision = true,
): Promise<McpConnectionRow> {
  return (await updateConnectionCasResult(row, patch, enabledLimit, incrementRevision)).updated;
}

export async function updateConnectionCasWithPrevious(
  row: McpConnectionRow,
  patch: Partial<typeof mcpConnection.$inferInsert>,
  enabledLimit?: number,
  incrementRevision = true,
): Promise<{ updated: McpConnectionRow; previous: McpConnectionRow }> {
  return updateConnectionCasResult(row, patch, enabledLimit, incrementRevision);
}

export async function listConnectionTools(connectionId: string): Promise<McpConnectionToolRow[]> {
  return db
    .select()
    .from(mcpConnectionTool)
    .where(eq(mcpConnectionTool.connectionId, connectionId))
    .orderBy(asc(mcpConnectionTool.toolName));
}

type DiscoveredToolRecord = {
  definition: McpToolDefinition;
  fingerprint: string;
  fingerprints: ToolFingerprintSet;
  modelToolName: string;
  decision: ToolPolicyDecision;
  sourceReviewed: boolean;
};

type DiscoveryConnectionState = {
  fingerprint: string;
  previousFingerprint: string | null;
  tested?: boolean;
  configurationRevision: number;
  authFingerprint: string;
  endpointOrigin: string;
  endpointPathHash: string;
  catalogRevision: string;
  serverName: string | null;
  serverVersion: string | null;
  protocolVersion: string | null;
  capabilityMetadata: Record<string, unknown>;
};

export async function replaceDiscoveredTools(
  connectionId: string,
  records: readonly DiscoveredToolRecord[],
  discoveryState: DiscoveryConnectionState,
): Promise<{ changed: boolean }> {
  let changed = false;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connectionId}, 0))`);
    const [currentConnection] = await tx
      .select()
      .from(mcpConnection)
      .where(and(eq(mcpConnection.id, connectionId), isNull(mcpConnection.deletedAt)))
      .limit(1);
    if (
      !currentConnection ||
      currentConnection.configurationRevision !== discoveryState.configurationRevision ||
      currentConnection.authFingerprint !== discoveryState.authFingerprint ||
      currentConnection.endpointOrigin !== discoveryState.endpointOrigin ||
      currentConnection.endpointPathHash !== discoveryState.endpointPathHash ||
      currentConnection.catalogRevision !== discoveryState.catalogRevision ||
      currentConnection.status === "revoked"
    ) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    // A run and a maintenance refresh can discover the same revision in
    // parallel. An older manifest must not overwrite a different committed one.
    if (
      currentConnection.discoveryFingerprint !== discoveryState.previousFingerprint &&
      currentConnection.discoveryFingerprint !== discoveryState.fingerprint
    ) {
      throw new McpError("mcp_operation_in_progress", { status: 409, phase: "tool_discovery" });
    }
    const priorTools = await tx
      .select()
      .from(mcpConnectionTool)
      .where(eq(mcpConnectionTool.connectionId, connectionId));
    const priorByName = new Map(priorTools.map((tool) => [tool.toolName, tool]));
    const initialDiscovery = priorTools.length === 0 && currentConnection.lastDiscoveredAt === null;
    const names = records.map((record) => record.definition.name);
    if (names.length > 0) {
      await tx
        .update(mcpConnectionTool)
        .set({
          driftStatus: "removed",
          permission: "blocked",
          approvedFingerprint: null,
          enabled: false,
          approvedAt: sql`case when ${mcpConnectionTool.driftStatus} = 'removed' then ${mcpConnectionTool.approvedAt} else null end`,
          approvedBy: sql`case when ${mcpConnectionTool.driftStatus} = 'removed' then ${mcpConnectionTool.approvedBy} else null end`,
          removedAt: sql`coalesce(${mcpConnectionTool.removedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(and(eq(mcpConnectionTool.connectionId, connectionId), notInArray(mcpConnectionTool.toolName, names)));
    } else {
      await tx
        .update(mcpConnectionTool)
        .set({
          driftStatus: "removed",
          permission: "blocked",
          approvedFingerprint: null,
          enabled: false,
          approvedAt: sql`case when ${mcpConnectionTool.driftStatus} = 'removed' then ${mcpConnectionTool.approvedAt} else null end`,
          approvedBy: sql`case when ${mcpConnectionTool.driftStatus} = 'removed' then ${mcpConnectionTool.approvedBy} else null end`,
          removedAt: sql`coalesce(${mcpConnectionTool.removedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(eq(mcpConnectionTool.connectionId, connectionId));
    }
    for (const record of records) {
      const existing = priorByName.get(record.definition.name);
      const unchangedAllowed =
        record.decision.permission === "allow_read" && existing?.approvedFingerprint === record.fingerprint;
      const unchangedBlocked =
        existing?.discoveredFingerprint === record.fingerprint &&
        existing.permission === "blocked" &&
        existing.driftStatus === "approved" &&
        existing.approvedAt !== null;
      const automaticallyApproved =
        record.sourceReviewed &&
        record.decision.permission === "allow_read" &&
        ((!existing && initialDiscovery) ||
          (existing?.driftStatus === "unreviewed" &&
            existing.approvedBy === null &&
            existing.discoveredFingerprint === record.fingerprint));
      const automaticallyBlocked =
        record.sourceReviewed &&
        record.decision.permission === "blocked" &&
        record.decision.reviewedBlock &&
        (!existing ||
          (existing.policyRevision !== record.decision.policyRevision && existing.approvedBy === null) ||
          (existing.driftStatus === "unreviewed" && existing.approvedBy === null));
      const reviewed = unchangedAllowed || unchangedBlocked || automaticallyApproved || automaticallyBlocked;
      const permission: "allow_read" | "blocked" = unchangedAllowed || automaticallyApproved ? "allow_read" : "blocked";
      const approvedFingerprint = permission === "allow_read" ? record.fingerprint : null;
      const values = {
        connectionId,
        toolName: record.definition.name,
        modelToolName: record.modelToolName,
        description: record.definition.description ?? null,
        inputSchema: record.definition.inputSchema,
        outputSchema: record.definition.outputSchema ?? null,
        annotations: record.definition.annotations ?? null,
        toolMeta: record.definition._meta ?? null,
        // Full canonical manifest + decomposed fingerprints (C-02): the review
        // UI can reconstruct exactly what the approval hash covers.
        manifestJson: record.definition as unknown as Record<string, unknown>,
        manifestFingerprint: record.fingerprints.manifestFingerprint,
        inputSchemaFingerprint: record.fingerprints.inputSchemaFingerprint,
        outputSchemaFingerprint: record.fingerprints.outputSchemaFingerprint,
        annotationFingerprint: record.fingerprints.annotationFingerprint,
        extensionFingerprint: record.fingerprints.extensionFingerprint,
        discoveredFingerprint: record.fingerprint,
        approvedFingerprint,
        permission,
        risk: record.decision.risk,
        enabled: permission === "allow_read",
        driftStatus: reviewed ? ("approved" as const) : existing ? ("changed" as const) : ("unreviewed" as const),
        policyReason: record.decision.reason,
        policyRevision: record.decision.policyRevision,
        lastSeenAt: new Date(),
        removedAt: null,
        approvedAt:
          unchangedAllowed || unchangedBlocked
            ? existing?.approvedAt
            : automaticallyApproved || automaticallyBlocked
              ? new Date()
              : null,
        updatedAt: new Date(),
      };
      await tx
        .insert(mcpConnectionTool)
        .values(values)
        .onConflictDoUpdate({ target: [mcpConnectionTool.connectionId, mcpConnectionTool.toolName], set: values });
    }
    const currentTools = await tx
      .select()
      .from(mcpConnectionTool)
      .where(eq(mcpConnectionTool.connectionId, connectionId));
    changed = currentTools.some(
      (tool) =>
        tool.driftStatus === "changed" ||
        tool.driftStatus === "unreviewed" ||
        (tool.driftStatus === "removed" && !tool.approvedAt),
    );
    const hasApprovedRead = currentTools.some(
      (tool) =>
        tool.enabled &&
        tool.permission === "allow_read" &&
        tool.risk === "read" &&
        tool.driftStatus === "approved" &&
        !tool.removedAt &&
        tool.approvedFingerprint === tool.discoveredFingerprint,
    );
    const now = new Date();
    await tx
      .update(mcpConnection)
      .set({
        status: changed ? "needs_review" : "connected",
        enabled: changed || !hasApprovedRead ? false : currentConnection.enabled,
        discoveryFingerprint: discoveryState.fingerprint,
        serverName: discoveryState.serverName,
        serverVersion: discoveryState.serverVersion,
        protocolVersion: discoveryState.protocolVersion,
        capabilityMetadata: discoveryState.capabilityMetadata,
        lastDiscoveredAt: now,
        ...(discoveryState.tested ? { lastTestedAt: now } : {}),
        lastHealthyAt: now,
        lastDriftAt: changed ? now : currentConnection.lastDriftAt,
        lastErrorCode: changed ? "mcp_tool_changed" : null,
        lastErrorPhase: changed ? "tool_review" : null,
        lastErrorHttpStatus: null,
        lastErrorAt: changed ? now : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(mcpConnection.id, connectionId),
          eq(mcpConnection.configurationRevision, discoveryState.configurationRevision),
        ),
      );
  });
  return { changed };
}

export async function approveConnectionTools(
  userId: string,
  connection: McpConnectionRow,
  approvals: readonly {
    name: string;
    permission: "blocked" | "allow_read";
    reviewedFingerprint?: string | null;
    approvedFingerprint?: string | null;
  }[],
  maximumAllowed?: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [currentConnection] = await tx
      .select({
        configurationRevision: mcpConnection.configurationRevision,
        discoveryFingerprint: mcpConnection.discoveryFingerprint,
        status: mcpConnection.status,
        deletedAt: mcpConnection.deletedAt,
      })
      .from(mcpConnection)
      .where(eq(mcpConnection.id, connection.id))
      .limit(1);
    if (
      !currentConnection ||
      currentConnection.deletedAt ||
      currentConnection.configurationRevision !== connection.configurationRevision ||
      !currentConnection.discoveryFingerprint ||
      (currentConnection.status !== "connected" && currentConnection.status !== "needs_review")
    ) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    const allRows = await tx.select().from(mcpConnectionTool).where(eq(mcpConnectionTool.connectionId, connection.id));
    const rows = allRows.filter((row) => approvals.some((approval) => approval.name === row.toolName));
    if (maximumAllowed !== undefined) {
      const requested = new Map(approvals.map((approval) => [approval.name, approval.permission]));
      const allowedCount = allRows.filter(
        (row) => (requested.get(row.toolName) ?? row.permission) === "allow_read",
      ).length;
      if (allowedCount > maximumAllowed) throw new McpError("mcp_tool_limit", { status: 409 });
    }
    for (const approval of approvals) {
      const row = rows.find((candidate) => candidate.toolName === approval.name);
      if (!row) throw new McpError("mcp_tool_not_approved", { status: 404 });
      const allow = approval.permission === "allow_read";
      const reviewedFingerprint = approval.reviewedFingerprint ?? approval.approvedFingerprint;
      if (reviewedFingerprint !== row.discoveredFingerprint) {
        throw new McpError("mcp_tool_changed", { status: 409 });
      }
      if (allow && (row.removedAt || row.risk !== "read" || reviewedFingerprint !== row.discoveredFingerprint)) {
        throw new McpError("mcp_tool_changed", { status: 409 });
      }
      await tx
        .update(mcpConnectionTool)
        .set({
          permission: approval.permission,
          enabled: allow,
          approvedFingerprint: allow ? row.discoveredFingerprint : null,
          driftStatus: row.removedAt ? "removed" : "approved",
          approvedAt: new Date(),
          approvedBy: userId,
          updatedAt: new Date(),
        })
        .where(eq(mcpConnectionTool.id, row.id));
    }
  });
}

export async function resolveConnectionReviewState(connection: McpConnectionRow): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [current] = await tx
      .select({
        configurationRevision: mcpConnection.configurationRevision,
        deletedAt: mcpConnection.deletedAt,
        enabled: mcpConnection.enabled,
      })
      .from(mcpConnection)
      .where(eq(mcpConnection.id, connection.id))
      .limit(1);
    if (!current || current.deletedAt || current.configurationRevision !== connection.configurationRevision) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    const tools = await tx.select().from(mcpConnectionTool).where(eq(mcpConnectionTool.connectionId, connection.id));
    const changedRemaining = tools.some(
      (tool) =>
        tool.driftStatus === "changed" ||
        tool.driftStatus === "unreviewed" ||
        (tool.driftStatus === "removed" && !tool.approvedAt),
    );
    if (!changedRemaining) {
      const hasApprovedRead = tools.some(
        (tool) =>
          tool.enabled &&
          tool.permission === "allow_read" &&
          tool.risk === "read" &&
          tool.driftStatus === "approved" &&
          !tool.removedAt &&
          tool.approvedFingerprint === tool.discoveredFingerprint,
      );
      await tx
        .update(mcpConnection)
        .set({
          status: "connected",
          enabled: hasApprovedRead ? current.enabled : false,
          lastErrorCode: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(mcpConnection.id, connection.id),
            eq(mcpConnection.configurationRevision, connection.configurationRevision),
          ),
        );
    }
    return !changedRemaining;
  });
}

export async function resetConnectionTools(connectionId: string, configurationRevision: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connectionId}, 0))`);
    const [current] = await tx
      .select({ configurationRevision: mcpConnection.configurationRevision, deletedAt: mcpConnection.deletedAt })
      .from(mcpConnection)
      .where(eq(mcpConnection.id, connectionId))
      .limit(1);
    if (!current || current.deletedAt || current.configurationRevision !== configurationRevision) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    await tx
      .update(mcpConnectionTool)
      .set({
        permission: "blocked",
        enabled: false,
        approvedFingerprint: null,
        driftStatus: "unreviewed",
        approvedAt: null,
        approvedBy: null,
        updatedAt: new Date(),
      })
      .where(eq(mcpConnectionTool.connectionId, connectionId));
  });
  await invalidateDiscoveryCache(connectionId);
}

export async function softDeleteConnection(row: McpConnectionRow): Promise<McpConnectionRow> {
  const deleted = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.id}, 0))`);
    const [current] = await tx.select().from(mcpConnection).where(eq(mcpConnection.id, row.id)).limit(1).for("update");
    if (
      !current ||
      current.deletedAt ||
      current.userId !== row.userId ||
      current.configurationRevision !== row.configurationRevision
    ) {
      return null;
    }
    const [saved] = await tx
      .update(mcpConnection)
      .set({
        enabled: false,
        status: "revoked",
        encryptedCredentialEnvelope: null,
        credentialKid: null,
        credentialUpdatedAt: null,
        authFingerprint: randomBytes(32).toString("hex"),
        discoveryFingerprint: null,
        lastTestedAt: null,
        lastHealthyAt: null,
        lastDiscoveredAt: null,
        lastDriftAt: null,
        lastErrorCode: null,
        lastErrorPhase: null,
        lastErrorHttpStatus: null,
        lastErrorAt: null,
        deletedAt: current.source === "custom" ? new Date() : null,
        revokedAt: new Date(),
        configurationRevision: current.configurationRevision + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(mcpConnection.id, row.id), eq(mcpConnection.configurationRevision, current.configurationRevision)))
      .returning({ id: mcpConnection.id });
    if (!saved) return null;
    await tx
      .update(mcpConnectionTool)
      .set({
        permission: "blocked",
        enabled: false,
        approvedFingerprint: null,
        driftStatus: "unreviewed",
        approvedAt: null,
        approvedBy: null,
        updatedAt: new Date(),
      })
      .where(eq(mcpConnectionTool.connectionId, row.id));
    return current;
  });
  if (!deleted) throw new McpError("mcp_tool_changed", { status: 409 });
  await invalidateDiscoveryCache(row.id);
  return deleted;
}

export async function listRunSnapshots(runId: string): Promise<McpRunSnapshotRow[]> {
  return db.select().from(agentRunMcpConnection).where(eq(agentRunMcpConnection.runId, runId));
}

export async function insertRunSnapshot(values: typeof agentRunMcpConnection.$inferInsert): Promise<void> {
  await db.insert(agentRunMcpConnection).values(values).onConflictDoNothing();
}

export async function markConnectionUsed(connectionId: string): Promise<void> {
  await db.update(mcpConnection).set({ lastUsedAt: new Date() }).where(eq(mcpConnection.id, connectionId));
}

export async function markConnectionState(
  connectionId: string,
  configurationRevision: number,
  patch: Partial<
    Pick<
      McpConnectionRow,
      | "enabled"
      | "status"
      | "lastErrorCode"
      | "lastErrorPhase"
      | "lastErrorHttpStatus"
      | "lastErrorAt"
      | "lastHealthyAt"
      | "lastTestedAt"
      | "lastDiscoveredAt"
      | "lastDriftAt"
      | "discoveryFingerprint"
      | "serverName"
      | "serverVersion"
      | "protocolVersion"
      | "capabilityMetadata"
    >
  >,
): Promise<void> {
  await db
    .update(mcpConnection)
    .set({ ...patch, updatedAt: new Date() })
    .where(
      and(
        eq(mcpConnection.id, connectionId),
        eq(mcpConnection.configurationRevision, configurationRevision),
        isNull(mcpConnection.deletedAt),
      ),
    );
}

export function publicTool(row: McpConnectionToolRow) {
  return {
    name: row.toolName,
    description: row.description,
    inputSchema: row.inputSchema,
    outputSchema: row.outputSchema,
    annotations: row.annotations,
    // Full canonical manifest and decomposed fingerprints (C-02): the review
    // surface shows exactly what the approval fingerprint covers.
    manifest: row.manifestJson,
    manifestFingerprint: row.manifestFingerprint,
    inputSchemaFingerprint: row.inputSchemaFingerprint,
    outputSchemaFingerprint: row.outputSchemaFingerprint,
    annotationFingerprint: row.annotationFingerprint,
    extensionFingerprint: row.extensionFingerprint,
    discoveredFingerprint: row.discoveredFingerprint,
    approvedFingerprint: row.approvedFingerprint,
    permission: row.permission,
    risk: row.risk,
    enabled: row.enabled,
    driftStatus: row.driftStatus,
    policyReason: row.policyReason,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    approvedAt: row.approvedAt?.toISOString() ?? null,
  };
}
