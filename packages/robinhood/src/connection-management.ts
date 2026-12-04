import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getEnv, MCP_LIMITS } from "@robinhood-agent/config";
import { db, schema } from "@robinhood-agent/db";
import { McpError } from "@robinhood-agent/mcp";
import { deriveCredentialState, deriveOperationalState, isStaleVerifying, type OperationalState } from "@robinhood-agent/mcp/internal";
import { reviewedRobinhoodMcpTools } from "./tool-classification.js";
import { getRobinhoodConnection } from "./oauth-provider.js";

const robinhoodToolReviewSchema = z
  .object({
    tools: z
      .array(
        z
          .object({
            name: z.string().min(1).max(256),
            permission: z.enum(["blocked", "allow_read"]),
            reviewedFingerprint: z.string().length(64),
          })
          .strict(),
      )
      .min(1)
      .max(MCP_LIMITS.discoveredToolsCeiling)
      .refine((tools) => new Set(tools.map((tool) => tool.name)).size === tools.length, "Tool names must be unique"),
  })
  .strict();

function publicTool(row: typeof schema.mcpToolDiscovery.$inferSelect) {
  const policy = reviewedRobinhoodMcpTools[row.toolName];
  const eligible = policy?.risk === "read" && policy.exposeToAgent;
  const allowed = Boolean(
    eligible &&
    row.exposeToAgent &&
    row.discoveredFingerprint &&
    row.approvedFingerprint === row.discoveredFingerprint &&
    row.driftStatus === "approved",
  );
  return {
    name: row.toolName,
    description: row.description,
    inputSchema: row.inputSchema ?? { type: "object", properties: {} },
    discoveredFingerprint: row.discoveredFingerprint,
    approvedFingerprint: row.approvedFingerprint,
    permission: allowed ? ("allow_read" as const) : ("blocked" as const),
    risk: row.classification,
    reviewable: policy?.risk === "read",
    enabled: allowed,
    driftStatus: row.driftStatus,
    policyReason: policy?.rationale ?? "This Robinhood capability is not in Archer's reviewed registry.",
    approvedAt: row.approvedAt?.toISOString() ?? null,
  };
}

function isEligibleReadTool(row: typeof schema.mcpToolDiscovery.$inferSelect): boolean {
  const policy = reviewedRobinhoodMcpTools[row.toolName];
  return Boolean(
    policy?.risk === "read" &&
    policy.exposeToAgent &&
    row.classification === "read" &&
    row.discoveredFingerprint &&
    !row.removedAt,
  );
}

function isApprovedReadTool(row: typeof schema.mcpToolDiscovery.$inferSelect): boolean {
  return Boolean(
    isEligibleReadTool(row) &&
    row.exposeToAgent &&
    row.approvedFingerprint === row.discoveredFingerprint &&
    row.driftStatus === "approved",
  );
}

function publicConnection(row: NonNullable<Awaited<ReturnType<typeof getRobinhoodConnection>>>) {
  const credentialConfigured = Boolean(row.encryptedTokenEnvelope) && row.status !== "revoked";
  const endpointUrl =
    row.endpointOrigin === new URL(getEnv().ROBINHOOD_MCP_URL).origin
      ? new URL(getEnv().ROBINHOOD_MCP_URL).href
      : null;
  return {
    id: row.id,
    enabled: row.enabled,
    status: row.status,
    endpointOrigin: row.endpointOrigin,
    endpointUrl,
    serverName: row.serverName,
    serverVersion: row.serverVersion,
    protocolVersion: row.protocolVersion,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
    lastDiscoveredAt: row.lastDiscoveredAt?.toISOString() ?? null,
    lastHealthyAt: row.lastHealthyAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    lastErrorCode: row.lastErrorCode,
    lastErrorPhase: row.lastErrorPhase,
    lastErrorHttpStatus: row.lastErrorHttpStatus,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    credentialConfigured,
    credentialState: deriveCredentialState({ status: row.status, configured: credentialConfigured }),
  };
}

export async function listRobinhoodConnectionTools(userId: string) {
  const connection = await getRobinhoodConnection(userId);
  if (!connection) return null;
  const rows = await db
    .select()
    .from(schema.mcpToolDiscovery)
    .where(eq(schema.mcpToolDiscovery.connectionId, connection.id))
    .orderBy(asc(schema.mcpToolDiscovery.toolName));
  const tools = rows.filter((tool) => Boolean(tool.discoveredFingerprint)).map(publicTool);
  const policyReviewedReadToolCount = Object.values(reviewedRobinhoodMcpTools).filter(
    (policy) => policy.risk === "read" && policy.exposeToAgent,
  ).length;
  const discoveredToolCount = rows.filter((tool) => Boolean(tool.discoveredFingerprint) && !tool.removedAt).length;
  const eligibleReadToolCount = rows.filter(isEligibleReadTool).length;
  const approvedReadToolCount = rows.filter(isApprovedReadTool).length;
  const changedToolCount = rows.filter((tool) => {
    const policy = reviewedRobinhoodMcpTools[tool.toolName];
    return (
      policy?.risk === "read" &&
      (tool.driftStatus === "changed" || tool.driftStatus === "unreviewed" || tool.driftStatus === "removed")
    );
  }).length;
  const setupExpired =
    connection.status === "pending" &&
    Date.now() - connection.updatedAt.getTime() >= getEnv().ROBINHOOD_OAUTH_FLOW_TTL_SECONDS * 1_000;
  const staleVerifying = connection.status === "verifying" && isStaleVerifying(connection.updatedAt);
  const status = setupExpired
    ? ("setup_expired" as const)
    : staleVerifying
      ? ("unhealthy" as const)
      : connection.status === "connected"
        ? ("ready" as const)
        : connection.status === "pending"
          ? ("connecting" as const)
          : connection.status;
  const credentialConfigured = Boolean(connection.encryptedTokenEnvelope) && connection.status !== "revoked";
  const operationalState: OperationalState = deriveOperationalState({
    status: staleVerifying ? "unhealthy" : connection.status,
    setupExpired,
    enabled: connection.enabled,
    credentialConfigured,
    lastDiscoveredAt: connection.lastDiscoveredAt,
    lastHealthyAt: connection.lastHealthyAt,
    approvedReadToolCount,
    eligibleReadToolCount,
  });
  return {
    connection: {
      ...publicConnection(connection),
      driver: "robinhood_brokerage" as const,
      source: "catalog" as const,
      catalogKey: "robinhood_trading" as const,
      name: "Robinhood Trading",
      displayName: "Robinhood Trading",
      publisher: "Robinhood",
      description:
        "Brokerage accounts, portfolio, market data, watchlists, scanners, and application-controlled trading.",
      connectionStatus: connection.status,
      status,
      operationalState,
      authType: "oauth2" as const,
      policyReviewedReadToolCount,
      discoveredToolCount,
      eligibleReadToolCount,
      approvedReadToolCount,
      changedToolCount,
      availableActions: {
        configure: true,
        enable: operationalState === "ready_disabled",
        disable: connection.enabled,
        reconnect:
          connection.status === "refresh_required" || connection.status === "pending" || connection.status === "error",
        retry:
          connection.status === "unhealthy" ||
          connection.status === "error" ||
          connection.status === "refresh_required" ||
          (connection.status === "connected" && !connection.lastDiscoveredAt),
        rediscover:
          connection.status !== "pending" && connection.status !== "revoked" && connection.status !== "verifying",
        delete: true,
      },
    },
    tools,
  };
}

export async function setRobinhoodConnectionEnabled(userId: string, enabled: boolean) {
  const connection = await getRobinhoodConnection(userId);
  if (!connection) throw new McpError("mcp_auth_required", { status: 409 });
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [current] = await tx
      .select()
      .from(schema.robinhoodConnection)
      .where(eq(schema.robinhoodConnection.id, connection.id))
      .limit(1);
    if (!current || current.configurationRevision !== connection.configurationRevision) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    if (enabled) {
      if (!current.encryptedTokenEnvelope || current.status === "revoked") {
        throw new McpError("mcp_auth_required", { status: 409 });
      }
      if (current.status === "refresh_required") {
        throw new McpError("mcp_auth_required", { status: 409 });
      }
      if (current.status !== "connected") {
        throw new McpError(current.status === "needs_review" ? "mcp_tool_changed" : "mcp_server_unavailable", { status: 409 });
      }
      if (!current.lastHealthyAt) {
        throw new McpError("mcp_server_unavailable", { status: 409 });
      }
      if (!current.lastDiscoveredAt) {
        throw new McpError("mcp_discovery_required", { status: 409 });
      }
      const tools = await tx
        .select()
        .from(schema.mcpToolDiscovery)
        .where(eq(schema.mcpToolDiscovery.connectionId, current.id));
      if (!tools.some(isEligibleReadTool)) {
        throw new McpError("mcp_no_eligible_tools", { status: 409 });
      }
      if (!tools.some(isApprovedReadTool)) {
        throw new McpError("mcp_tool_not_approved", { status: 409 });
      }
    }
    const [updated] = await tx
      .update(schema.robinhoodConnection)
      .set({
        enabled,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.robinhoodConnection.id, current.id),
          eq(schema.robinhoodConnection.configurationRevision, current.configurationRevision),
        ),
      )
      .returning();
    if (!updated) throw new McpError("mcp_tool_changed", { status: 409 });
    return updated;
  });
}

export async function reviewRobinhoodConnectionTools(userId: string, raw: unknown) {
  const input = robinhoodToolReviewSchema.parse(raw);
  const connection = await getRobinhoodConnection(userId);
  if (!connection) throw new McpError("mcp_auth_required", { status: 409 });
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [currentConnection] = await tx
      .select({
        configurationRevision: schema.robinhoodConnection.configurationRevision,
        discoveryFingerprint: schema.robinhoodConnection.discoveryFingerprint,
        status: schema.robinhoodConnection.status,
        enabled: schema.robinhoodConnection.enabled,
      })
      .from(schema.robinhoodConnection)
      .where(eq(schema.robinhoodConnection.id, connection.id))
      .limit(1);
    if (
      !currentConnection ||
      currentConnection.configurationRevision !== connection.configurationRevision ||
      !currentConnection.discoveryFingerprint ||
      (currentConnection.status !== "connected" &&
        currentConnection.status !== "needs_review")
    ) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    const rows = await tx
      .select()
      .from(schema.mcpToolDiscovery)
      .where(
        and(
          eq(schema.mcpToolDiscovery.connectionId, connection.id),
          inArray(
            schema.mcpToolDiscovery.toolName,
            input.tools.map((tool) => tool.name),
          ),
        ),
      );
    for (const approval of input.tools) {
      const row = rows.find((candidate) => candidate.toolName === approval.name);
      if (!row || !row.discoveredFingerprint || row.discoveredFingerprint !== approval.reviewedFingerprint) {
        throw new Error("Robinhood tool definition changed before the review was saved");
      }
      const allow = approval.permission === "allow_read";
      if (allow && !isEligibleReadTool(row)) {
        throw new Error("This Robinhood tool cannot be exposed to the agent");
      }
      const [updated] = await tx
        .update(schema.mcpToolDiscovery)
        .set({
          exposeToAgent: allow,
          approvedFingerprint: allow ? row.discoveredFingerprint : null,
          driftStatus: row.driftStatus === "removed" ? "removed" : "approved",
          approvedAt: new Date(),
          approvedBy: userId,
        })
        .where(
          and(
            eq(schema.mcpToolDiscovery.id, row.id),
            eq(schema.mcpToolDiscovery.discoveredFingerprint, approval.reviewedFingerprint),
          ),
        )
        .returning({ id: schema.mcpToolDiscovery.id });
      if (!updated) throw new Error("Robinhood tool definition changed before the review was saved");
    }
    const currentRows = await tx
      .select()
      .from(schema.mcpToolDiscovery)
      .where(eq(schema.mcpToolDiscovery.connectionId, connection.id));
    const outstandingReviewedDrift = currentRows.some((tool) => {
      const policy = reviewedRobinhoodMcpTools[tool.toolName];
      if (policy?.risk !== "read") return false;
      const acknowledgedReadRemoval = tool.driftStatus === "removed" && tool.approvedAt !== null;
      return tool.driftStatus !== "approved" && !acknowledgedReadRemoval;
    });
    if (!outstandingReviewedDrift) {
      const hasApprovedRead = currentRows.some(isApprovedReadTool);
      const failedAt = new Date();
      await tx
        .update(schema.robinhoodConnection)
        .set({
          status: "connected",
          enabled: hasApprovedRead ? currentConnection.enabled : false,
          lastErrorCode: null,
          lastErrorPhase: null,
          lastErrorHttpStatus: null,
          lastErrorAt: null,
          updatedAt: failedAt,
        })
        .where(
          and(
            eq(schema.robinhoodConnection.id, connection.id),
            eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
          ),
        );
    }
    // Permission-only changes may not touch a watched connection column.
    // Reuse the trigger's once-per-transaction revision function.
    await tx.execute(sql`select bump_external_read_scope('broker_connection', ${connection.id}::text)`);
  });
  return listRobinhoodConnectionTools(userId);
}
