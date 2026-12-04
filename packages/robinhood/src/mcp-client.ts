import { createHash, randomUUID } from "node:crypto";
import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { getEnv, MCP_LIMITS } from "@robinhood-agent/config";
import { db, schema } from "@robinhood-agent/db";
import { McpError } from "@robinhood-agent/mcp";
import {
  acquireMaintenanceLock,
  classifyMcpError,
  connectedSourceModelOutput,
  createArcherStreamableHttpTransport,
  fingerprintServerIdentity,
  fingerprintTool,
  fingerprintToolSet,
  getCatalogEntry,
  mcpToolDefinitionSchema,
  openDiscoveryCache,
  sanitizeMcpResult,
  stableJson,
  validateJsonSchemaInput,
  validateRemoteUrl,
} from "@robinhood-agent/mcp/internal";
import type { McpToolDefinition } from "@robinhood-agent/mcp/internal";
import type { McpErrorPhase } from "@robinhood-agent/mcp/internal";
import type {
  ExternalToolExecutionTelemetry,
  ExternalToolRegistry,
  ExternalToolRuntimeMetadata,
} from "@robinhood-agent/mcp";
import { sha256Canonical } from "@robinhood-agent/trading";
import { getRobinhoodConnection, RobinhoodOAuthProvider, robinhoodUnavailable } from "./oauth-provider.js";
import { classifyDiscoveredMcpTools, reviewedRobinhoodMcpTools } from "./tool-classification.js";
import type { ClassifiedMcpTool, DiscoveredMcpTool } from "./tool-classification.js";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "robinhood-mcp" });

type ExecutableTool = {
  execute?: (input: unknown, options: unknown) => unknown;
};

export type RobinhoodMcpSession = {
  connection: typeof schema.robinhoodConnection.$inferSelect;
  client: { close: () => Promise<void> };
  readTools: Record<string, ExecutableTool>;
  approvedReadTools: Array<{ name: string; approvedFingerprint: string }>;
  registry: ExternalToolRegistry;
  classified: ClassifiedMcpTool[];
  callReadTool(name: string, input: unknown): Promise<unknown>;
  callApplicationTool(name: string, wrapper: string, input: unknown): Promise<unknown>;
};

type RobinhoodMcpSessionOptions = {
  maintenance?: boolean;
  approvedReadTools?: ReadonlyArray<{ name: string; approvedFingerprint: string }>;
};

type RobinhoodConnection = typeof schema.robinhoodConnection.$inferSelect;

type RobinhoodVerificationReason = "oauth" | "manual_test" | "rediscovery" | "health_check";

type RobinhoodVerificationResult = {
  ok: boolean;
  status: RobinhoodConnection["status"];
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  errorCode?: string;
  errorPhase?: McpErrorPhase | null;
};

function assertUniqueToolNames(definitions: ReadonlyArray<{ name: string }>): void {
  if (new Set(definitions.map((definition) => definition.name)).size !== definitions.length) {
    throw new McpError("mcp_tool_schema_invalid", { status: 502 });
  }
}

function assertBoundedToolDefinition(value: unknown): number {
  const serialized = JSON.stringify(value);
  if (!serialized) throw new McpError("mcp_tool_schema_invalid", { status: 502 });
  const bytes = Buffer.byteLength(serialized);
  if (bytes > MCP_LIMITS.toolDefinitionBytes) {
    throw new McpError("mcp_tool_schema_invalid", { status: 502 });
  }
  const visit = (node: unknown, depth: number): void => {
    if (depth > 32) throw new McpError("mcp_tool_schema_invalid", { status: 502 });
    if (!node || typeof node !== "object") return;
    for (const child of Object.values(node as Record<string, unknown>)) visit(child, depth + 1);
  };
  visit(value, 0);
  return bytes;
}

export function robinhoodConnectionAuthFingerprint(connection: typeof schema.robinhoodConnection.$inferSelect): string {
  return (
    connection.authFingerprint ??
    createHash("sha256")
      .update(
        JSON.stringify({
          connectionId: connection.id,
          connectedAt: connection.connectedAt?.toISOString() ?? null,
          endpointOrigin: connection.endpointOrigin,
        }),
      )
      .digest("hex")
  );
}

/**
 * Open an authenticated MCP client against the authoritative Robinhood
 * endpoint using the official MCP Streamable HTTP transport wrapped in
 * Archer's guarded networking.
 */
async function initializeRobinhoodMcpClient(userId: string, connection: RobinhoodConnection) {
  const endpoint = await validateRemoteUrl(getEnv().ROBINHOOD_MCP_URL);
  if (connection.endpointOrigin !== endpoint.origin || connection.endpointPathHash !== endpoint.pathHash) {
    throw new McpError("mcp_auth_required", { status: 401 });
  }
  const provider = new RobinhoodOAuthProvider(userId, connection.id, connection.configurationRevision);
  const transport = createArcherStreamableHttpTransport({
    endpoint: endpoint.url.href,
    endpointOrigin: endpoint.origin,
    allowSameOriginRedirects: 1,
    initializationTimeoutMs: getEnv().MCP_INITIALIZATION_TIMEOUT_MS,
    timeoutMs: getEnv().MCP_TOOL_TIMEOUT_MS,
    authProvider: provider,
  });
  const client = await createMCPClient({
    clientName: "robinhood-agent-platform",
    version: "0.1.0",
    transport,
    initializationOptions: { signal: AbortSignal.timeout(getEnv().MCP_INITIALIZATION_TIMEOUT_MS) },
    maxRetries: 0,
    onUncaughtError(error) {
      log.error({ err: error, userId, connectionId: connection.id }, "Robinhood MCP uncaught error");
    },
  });
  return { client, endpoint };
}

function robinhoodServerIdentityChanged(connection: RobinhoodConnection, client: MCPClient): boolean {
  return (
    (connection.serverName !== null && connection.serverName !== client.serverInfo.name) ||
    (connection.serverVersion !== null && connection.serverVersion !== client.serverInfo.version) ||
    (connection.protocolVersion !== null && connection.protocolVersion !== client.initializeResult.protocolVersion) ||
    (connection.capabilityMetadata !== null &&
      stableJson(connection.capabilityMetadata) !== stableJson(client.initializeResult.capabilities))
  );
}

function isOutstandingRobinhoodReadReview(row: typeof schema.mcpToolDiscovery.$inferSelect): boolean {
  const policy = reviewedRobinhoodMcpTools[row.toolName];
  if (policy?.risk !== "read") return false;
  const acknowledgedRemoval = row.driftStatus === "removed" && row.approvedAt !== null;
  return row.driftStatus !== "approved" && !acknowledgedRemoval;
}

async function hasOutstandingRobinhoodReadReview(connectionId: string): Promise<boolean> {
  const tools = await db
    .select()
    .from(schema.mcpToolDiscovery)
    .where(eq(schema.mcpToolDiscovery.connectionId, connectionId));
  return tools.some(isOutstandingRobinhoodReadReview);
}

type RobinhoodDiscoveryContext = {
  definitions: McpToolDefinition[];
  classified: ClassifiedMcpTool[];
  fingerprints: Array<{ name: string; fingerprint: string }>;
  identity: MCPClient["serverInfo"];
  protocolVersion: string;
  serverCapabilities: Record<string, unknown>;
  endpoint: { origin: string; pathHash: string };
  catalogRevision: string;
  authFingerprint: string;
  identityChanged: boolean;
};

/** Fetch (or reuse the cached) tool definitions and classify them against
 * Archer's reviewed Robinhood registry. Performs no DB writes. */
async function collectRobinhoodDiscovery(
  connection: RobinhoodConnection,
  client: MCPClient,
  endpoint: { origin: string; pathHash: string },
  force: boolean,
): Promise<RobinhoodDiscoveryContext> {
  const authFingerprint = robinhoodConnectionAuthFingerprint(connection);
  const catalogRevision = getCatalogEntry("robinhood_trading")?.revision ?? "robinhood-trading-v1";
  const identity = client.serverInfo;
  const protocolVersion = client.initializeResult.protocolVersion;
  const serverCapabilities = client.initializeResult.capabilities;
  const serverIdentityFingerprint = fingerprintServerIdentity({
    name: identity.name,
    version: identity.version,
    serverInfo: identity,
    protocolVersion,
    capabilities: serverCapabilities,
  });
  const identityChanged = robinhoodServerIdentityChanged(connection, client);
  const discoveryCacheIdentity = {
    connectionId: connection.id,
    authFingerprint,
    catalogRevision,
    configurationRevision: connection.configurationRevision,
    endpointPathHash: connection.endpointPathHash ?? endpoint.pathHash,
    serverIdentityFingerprint,
  };
  const cache = await openDiscoveryCache(discoveryCacheIdentity, force || identityChanged);
  let definitions = cache?.tools;
  if (!definitions) {
    definitions = [];
    const seenCursors = new Set<string>();
    const discoverySignal = AbortSignal.timeout(getEnv().MCP_INITIALIZATION_TIMEOUT_MS);
    let definitionBytes = 0;
    let pages = 0;
    let cursor: string | undefined;
    do {
      pages += 1;
      if (pages > getEnv().MCP_MAX_DISCOVERED_TOOLS + 1)
        throw new Error("Robinhood MCP pagination exceeded the supported limit");
      const listed = await client.listTools({
        ...(cursor !== undefined ? { params: { cursor } } : {}),
        options: { signal: discoverySignal },
      });
      for (const tool of listed.tools) {
        definitionBytes += assertBoundedToolDefinition(tool);
        if (definitionBytes > getEnv().MCP_RAW_RESPONSE_MAX_BYTES)
          throw new Error("Robinhood MCP discovery response exceeds the supported limit");
        definitions.push(mcpToolDefinitionSchema.parse(tool));
        if (definitions.length > getEnv().MCP_MAX_DISCOVERED_TOOLS)
          throw new Error("Robinhood MCP exposed too many tools");
      }
      cursor = listed.nextCursor;
      if (cursor !== undefined) {
        if (seenCursors.has(cursor)) throw new Error("Robinhood MCP returned a repeated pagination cursor");
        seenCursors.add(cursor);
      }
    } while (cursor !== undefined);
    assertUniqueToolNames(definitions);
    if ((await cache?.store(definitions)) === false) {
      throw new McpError("mcp_operation_in_progress", { status: 409 });
    }
  }
  const discovered: DiscoveredMcpTool[] = definitions.map((tool) => ({
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: tool.inputSchema,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  }));
  const classified = classifyDiscoveredMcpTools(discovered);
  const fingerprints: Array<{ name: string; fingerprint: string }> = [];
  for (const item of classified) {
    const definition = definitions.find((candidate) => candidate.name === item.name);
    if (!definition) continue;
    fingerprints.push({
      name: item.name,
      fingerprint: fingerprintTool(definition, {
        serverName: identity.name,
        serverVersion: identity.version,
        serverInfo: identity,
        protocolVersion,
        serverCapabilities,
        endpointOrigin: endpoint.origin,
        endpointPathHash: endpoint.pathHash,
        policyRevision: catalogRevision,
      }),
    });
  }
  return {
    definitions,
    classified,
    fingerprints,
    identity,
    protocolVersion,
    serverCapabilities,
    endpoint,
    catalogRevision,
    authFingerprint,
    identityChanged,
  };
}

/**
 * Atomically persist a completed discovery: tool rows, fingerprints, server
 * metadata, health/discovery timestamps, and the resulting status. `connected`
 * is only written here, after initialize + discovery both succeeded.
 */
async function persistRobinhoodDiscovery(
  userId: string,
  connection: RobinhoodConnection,
  context: RobinhoodDiscoveryContext,
  options: { maintenance: boolean; approvedReadTools?: ReadonlyArray<{ name: string; approvedFingerprint: string }> },
): Promise<{ hasDrift: boolean; hasApprovedRead: boolean; sessionApprovedNames: Set<string> }> {
  const { definitions, classified, fingerprints } = context;
  const { identity, protocolVersion, serverCapabilities } = context;
  const { endpoint, catalogRevision, authFingerprint } = context;
  const snapshotApprovals = options.approvedReadTools
    ? new Map(options.approvedReadTools.map((tool) => [tool.name, tool.approvedFingerprint]))
    : undefined;
  const fingerprintByName = new Map(fingerprints.map((tool) => [tool.name, tool.fingerprint]));
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [currentConnection] = await tx
      .select()
      .from(schema.robinhoodConnection)
      .where(eq(schema.robinhoodConnection.id, connection.id))
      .limit(1);
    if (
      !currentConnection ||
      !currentConnection.encryptedTokenEnvelope ||
      currentConnection.configurationRevision !== connection.configurationRevision ||
      robinhoodConnectionAuthFingerprint(currentConnection) !== authFingerprint ||
      currentConnection.status === "pending" ||
      currentConnection.status === "revoked" ||
      (!options.maintenance && currentConnection.status !== "connected")
    ) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    const priorTools = await tx
      .select()
      .from(schema.mcpToolDiscovery)
      .where(eq(schema.mcpToolDiscovery.connectionId, connection.id));
    const priorByName = new Map(priorTools.map((tool) => [tool.toolName, tool]));
    const initialDiscovery = priorTools.length === 0 && currentConnection.lastDiscoveredAt === null;
    const sourcePolicyChanged = currentConnection.catalogRevision !== catalogRevision;
    const discoveredNames = definitions.map((definition) => definition.name);
    const connectionFingerprint = fingerprintToolSet(fingerprints);
    if (currentConnection.discoveryFingerprint !== connection.discoveryFingerprint &&
      currentConnection.discoveryFingerprint !== connectionFingerprint) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }

    // Fast path: the persisted discovery already exactly matches the freshly
    // discovered set — same tools, same fingerprints, every reviewed tool in
    // its settled approved state, and no removed tools pending. In that case
    // the per-tool upsert loop below would write identical rows, so skip it
    // and only refresh the usage/health timestamps. This turns the ~60-statement
    // persistence transaction on every cache-miss session into 3 statements
    // while keeping the advisory lock and connection validation intact.
    const discoverySettled =
      !options.maintenance &&
      !sourcePolicyChanged &&
      !context.identityChanged &&
      priorTools.length === discoveredNames.length &&
      discoveredNames.length > 0 &&
      discoveredNames.every((name) => {
        const existing = priorByName.get(name);
        const discoveredFingerprint = fingerprintByName.get(name);
        return (
          existing !== undefined &&
          discoveredFingerprint !== undefined &&
          existing.discoveredFingerprint === discoveredFingerprint &&
          existing.approvedFingerprint === discoveredFingerprint &&
          existing.driftStatus === "approved"
        );
      });

    if (discoverySettled) {
      const approvedNames = new Set<string>();
      let hasApprovedRead = false;
      for (const item of classified) {
        const existing = priorByName.get(item.name);
        const discoveredFingerprint = fingerprintByName.get(item.name);
        if (!existing || discoveredFingerprint === undefined) continue;
        const approved = existing.approvedFingerprint === discoveredFingerprint;
        if (approved && item.classification.risk === "read" && item.classification.exposeToAgent) {
          hasApprovedRead = true;
        }
        if (
          approved &&
          (item.classification.risk !== "read" ||
            !snapshotApprovals ||
            snapshotApprovals.get(item.name) === discoveredFingerprint)
        ) {
          approvedNames.add(item.name);
        }
      }
      const checkedAt = new Date();
      const [updatedConnection] = await tx
        .update(schema.robinhoodConnection)
        .set({
          ...(!options.maintenance ? { lastUsedAt: checkedAt } : {}),
          lastTestedAt: checkedAt,
          lastDiscoveredAt: checkedAt,
          lastHealthyAt: checkedAt,
        })
        .where(
          and(
            eq(schema.robinhoodConnection.id, connection.id),
            eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
            eq(schema.robinhoodConnection.status, currentConnection.status),
          ),
        )
        .returning({ id: schema.robinhoodConnection.id });
      if (!updatedConnection) throw new McpError("mcp_tool_changed", { status: 409 });
      return { hasDrift: false, hasApprovedRead, sessionApprovedNames: approvedNames };
    }

    if (discoveredNames.length > 0) {
      await tx
        .update(schema.mcpToolDiscovery)
        .set({
          exposeToAgent: false,
          approvedFingerprint: null,
          driftStatus: "removed",
          approvedAt: sql`case when ${schema.mcpToolDiscovery.driftStatus} = 'removed' then ${schema.mcpToolDiscovery.approvedAt} else null end`,
          approvedBy: sql`case when ${schema.mcpToolDiscovery.driftStatus} = 'removed' then ${schema.mcpToolDiscovery.approvedBy} else null end`,
          removedAt: sql`coalesce(${schema.mcpToolDiscovery.removedAt}, now())`,
        })
        .where(
          and(
            eq(schema.mcpToolDiscovery.connectionId, connection.id),
            notInArray(schema.mcpToolDiscovery.toolName, discoveredNames),
          ),
        );
    } else {
      await tx
        .update(schema.mcpToolDiscovery)
        .set({
          exposeToAgent: false,
          approvedFingerprint: null,
          driftStatus: "removed",
          approvedAt: sql`case when ${schema.mcpToolDiscovery.driftStatus} = 'removed' then ${schema.mcpToolDiscovery.approvedAt} else null end`,
          approvedBy: sql`case when ${schema.mcpToolDiscovery.driftStatus} = 'removed' then ${schema.mcpToolDiscovery.approvedBy} else null end`,
          removedAt: sql`coalesce(${schema.mcpToolDiscovery.removedAt}, now())`,
        })
        .where(eq(schema.mcpToolDiscovery.connectionId, connection.id));
    }

    let reviewedToolDrift = false;
    let hasApprovedRead = false;
    const sessionApprovedNames = new Set<string>();
    for (const item of classified) {
      const definition = definitions.find((candidate) => candidate.name === item.name);
      if (!definition) continue;
      const discoveredFingerprint = fingerprintByName.get(item.name);
      if (!discoveredFingerprint) continue;
      const existing = priorByName.get(item.name);
      const reviewedPolicy = reviewedRobinhoodMcpTools[item.name];
      const sourceApproved = item.reviewed && item.classification.risk !== "blocked";
      const securityBlockedRead = reviewedPolicy?.risk === "read" && item.classification.risk === "blocked";
      const unchanged = existing?.approvedFingerprint === discoveredFingerprint;
      const unchangedUserBlock =
        existing?.discoveredFingerprint === discoveredFingerprint &&
        existing.approvedFingerprint === null &&
        existing.driftStatus === "approved" &&
        existing.approvedBy !== null &&
        !existing.exposeToAgent;
      const automaticallyBlocked = item.classification.risk === "blocked" && !securityBlockedRead;
      const initiallyApproved =
        sourceApproved &&
        ((!existing && initialDiscovery) ||
          (existing?.driftStatus === "unreviewed" &&
            existing.approvedBy === null &&
            existing.discoveredFingerprint === discoveredFingerprint) ||
          (sourcePolicyChanged && (!existing || existing.approvedBy === null)));
      const approved = unchanged || initiallyApproved;
      const reviewed = approved || unchangedUserBlock || automaticallyBlocked;
      const approvedForSession =
        approved &&
        (item.classification.risk !== "read" ||
          !snapshotApprovals ||
          snapshotApprovals.get(item.name) === discoveredFingerprint);
      if (approvedForSession) sessionApprovedNames.add(item.name);
      const approvedAt =
        unchanged || unchangedUserBlock
          ? (existing?.approvedAt ?? new Date())
          : initiallyApproved || automaticallyBlocked
            ? new Date()
            : (existing?.approvedAt ?? null);
      if (reviewedPolicy?.risk === "read" && !reviewed) reviewedToolDrift = true;
      if (approved && item.classification.risk === "read" && item.classification.exposeToAgent) {
        hasApprovedRead = true;
      }
      await tx
        .insert(schema.mcpToolDiscovery)
        .values({
          connectionId: connection.id,
          toolName: item.name,
          classification: item.classification.risk,
          exposeToAgent: approved && item.classification.risk === "read" && item.classification.exposeToAgent,
          schemaHash: item.inputSchema ? sha256Canonical(item.inputSchema) : null,
          description: definition.description ?? null,
          inputSchema: definition.inputSchema,
          outputSchema: definition.outputSchema ?? null,
          annotations: definition.annotations ?? null,
          toolMeta: definition._meta ?? null,
          discoveredFingerprint,
          approvedFingerprint: approved ? discoveredFingerprint : null,
          driftStatus: reviewed ? "approved" : existing ? "changed" : "unreviewed",
          policyRevision: catalogRevision,
          approvedAt,
          removedAt: null,
        })
        .onConflictDoUpdate({
          target: [schema.mcpToolDiscovery.connectionId, schema.mcpToolDiscovery.toolName],
          set: {
            classification: item.classification.risk,
            exposeToAgent: approved && item.classification.risk === "read" && item.classification.exposeToAgent,
            schemaHash: item.inputSchema ? sha256Canonical(item.inputSchema) : null,
            description: definition.description ?? null,
            inputSchema: definition.inputSchema,
            outputSchema: definition.outputSchema ?? null,
            annotations: definition.annotations ?? null,
            toolMeta: definition._meta ?? null,
            discoveredFingerprint,
            approvedFingerprint: approved ? discoveredFingerprint : null,
            driftStatus: reviewed ? "approved" : "changed",
            policyRevision: catalogRevision,
            approvedAt,
            removedAt: null,
            lastSeenAt: sql`now()`,
          },
        });
      if (!item.reviewed) {
        log.warn(
          {
            userId,
            connectionId: connection.id,
            toolName: item.name,
            schemaHash: item.inputSchema ? sha256Canonical(item.inputSchema) : null,
          },
          "discovered MCP tool classified UNKNOWN_DENY",
        );
      }
    }
    const removedTools = await tx
      .select({
        toolName: schema.mcpToolDiscovery.toolName,
        approvedAt: schema.mcpToolDiscovery.approvedAt,
      })
      .from(schema.mcpToolDiscovery)
      .where(
        and(
          eq(schema.mcpToolDiscovery.connectionId, connection.id),
          eq(schema.mcpToolDiscovery.driftStatus, "removed"),
        ),
      );
    const unresolvedReviewedRemoval = removedTools.some((tool) => {
      const policy = reviewedRobinhoodMcpTools[tool.toolName];
      return policy?.risk === "read" && tool.approvedAt === null;
    });
    const hasDrift = reviewedToolDrift || unresolvedReviewedRemoval;
    const enabled = currentConnection.enabled && !hasDrift && hasApprovedRead;
    const checkedAt = new Date();
    const [updatedConnection] = await tx
      .update(schema.robinhoodConnection)
      .set({
        ...(!options.maintenance ? { lastUsedAt: checkedAt } : {}),
        lastTestedAt: checkedAt,
        lastDiscoveredAt: checkedAt,
        lastHealthyAt: checkedAt,
        lastDriftAt: hasDrift ? checkedAt : connection.lastDriftAt,
        discoveryFingerprint: connectionFingerprint,
        endpointOrigin: endpoint.origin,
        endpointPathHash: endpoint.pathHash,
        catalogRevision,
        serverName: identity.name,
        serverVersion: identity.version,
        protocolVersion,
        capabilityMetadata: serverCapabilities,
        status: hasDrift ? "needs_review" : "connected",
        enabled,
        lastErrorCode: hasDrift ? "mcp_tool_changed" : null,
        lastErrorPhase: hasDrift ? "tool_review" : null,
        lastErrorHttpStatus: null,
        lastErrorAt: hasDrift ? checkedAt : null,
        updatedAt: checkedAt,
      })
      .where(
        and(
          eq(schema.robinhoodConnection.id, connection.id),
          eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
          eq(schema.robinhoodConnection.status, currentConnection.status),
        ),
      )
      .returning({ id: schema.robinhoodConnection.id });
    if (!updatedConnection) throw new McpError("mcp_tool_changed", { status: 409 });
    return { hasDrift, hasApprovedRead, sessionApprovedNames };
  });
}

/** Persist an initialize-only health check without touching discovery state. */
async function persistRobinhoodHealthCheck(connection: RobinhoodConnection) {
  const checkedAt = new Date();
  const unresolvedReview = await hasOutstandingRobinhoodReadReview(connection.id);
  const status = unresolvedReview ? "needs_review" : "connected";
  const [updated] = await db
    .update(schema.robinhoodConnection)
    .set({
      lastTestedAt: checkedAt,
      lastHealthyAt: checkedAt,
      status,
      ...(status === "needs_review" ? { enabled: false } : {}),
      lastErrorCode: status === "needs_review" ? "mcp_tool_changed" : null,
      lastErrorPhase: status === "needs_review" ? "tool_review" : null,
      lastErrorHttpStatus: null,
      lastErrorAt: status === "needs_review" ? checkedAt : null,
      updatedAt: checkedAt,
    })
    .where(
      and(
        eq(schema.robinhoodConnection.id, connection.id),
        eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
        eq(schema.robinhoodConnection.status, "verifying"),
      ),
    )
    .returning({ id: schema.robinhoodConnection.id });
  if (!updated) throw new McpError("mcp_tool_changed", { status: 409 });
  return status;
}

/** Claim the post-credential, pre-verification persisted state. */
async function claimRobinhoodVerifying(connection: RobinhoodConnection): Promise<void> {
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [updated] = await tx
      .update(schema.robinhoodConnection)
      .set({ status: "verifying", updatedAt: new Date() })
      .where(
        and(
          eq(schema.robinhoodConnection.id, connection.id),
          eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
          eq(schema.robinhoodConnection.status, connection.status),
          sql`${schema.robinhoodConnection.discoveryFingerprint} is not distinct from ${connection.discoveryFingerprint}`,
        ),
      )
      .returning({ id: schema.robinhoodConnection.id });
    if (!updated) throw new McpError("mcp_tool_changed", { status: 409 });
  });
}

async function persistRobinhoodFailure(
  connection: RobinhoodConnection,
  error: McpError,
  phase: McpErrorPhase,
  expectedStatus: RobinhoodConnection["status"],
): Promise<void> {
  const unresolvedReview = await hasOutstandingRobinhoodReadReview(connection.id).catch(
    () => connection.status === "needs_review",
  );
  const preserveReview = error.code !== "mcp_auth_required" && unresolvedReview;
  const failedAt = new Date();
  await db
    .update(schema.robinhoodConnection)
    .set({
      status:
        error.code === "mcp_tool_changed" || preserveReview
          ? "needs_review"
          : error.code === "mcp_auth_required" || connection.status === "refresh_required"
            ? "refresh_required"
            : "unhealthy",
      ...(error.code === "mcp_tool_changed" || preserveReview ? { enabled: false } : {}),
      lastTestedAt: failedAt,
      lastErrorCode: error.code,
      lastErrorPhase: error.phase ?? phase,
      lastErrorHttpStatus: error.httpStatus,
      lastErrorAt: failedAt,
      updatedAt: failedAt,
    })
    .where(
      and(
        eq(schema.robinhoodConnection.id, connection.id),
        eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
        eq(schema.robinhoodConnection.status, expectedStatus),
      ),
    )
    .catch(cause => log.warn({ err: cause, connectionId: connection.id }, "Could not persist Robinhood connection failure"));
}

/**
 * Consolidated verification pipeline. `connected` is only ever persisted after
 * MCP initialize AND tool discovery both succeeded; an initialization-only test
 * can never produce an operationally ready connection.
 */
export async function verifyRobinhoodMcpConnection(
  userId: string,
  options: { reason: RobinhoodVerificationReason },
): Promise<RobinhoodVerificationResult> {
  const connection = await getRobinhoodConnection(userId);
  if (!connection || !connection.encryptedTokenEnvelope) {
    throw new McpError("mcp_auth_required", { status: 409 });
  }
  if (connection.status === "pending" || connection.status === "revoked") {
    throw new McpError("mcp_auth_required", { status: 409 });
  }
  const lease = await acquireMaintenanceLock(connection.id);
  let client: MCPClient | undefined;
  let phase: McpErrorPhase = "initialize";
  try {
    await claimRobinhoodVerifying(connection);
    const initialized = await initializeRobinhoodMcpClient(userId, connection);
    client = initialized.client;
    const { endpoint } = initialized;
    phase = "initialized";
    const catalogRevision = getCatalogEntry("robinhood_trading")?.revision ?? "robinhood-trading-v1";
    if (options.reason === "health_check" && connection.lastDiscoveredAt !== null &&
      connection.status !== "needs_review" &&
      connection.catalogRevision === catalogRevision && !robinhoodServerIdentityChanged(connection, client)) {
      const status = await persistRobinhoodHealthCheck(connection);
      return {
        ok: true,
        status,
        serverName: client.serverInfo.name,
        serverVersion: client.serverInfo.version,
        protocolVersion: client.initializeResult.protocolVersion,
        ...(status === "needs_review" ? { errorCode: "mcp_tool_changed", errorPhase: "tool_review" as const } : {}),
      };
    }
    phase = "tool_discovery";
    const forceDiscovery = options.reason === "oauth" || options.reason === "rediscovery";
    const context = await collectRobinhoodDiscovery(connection, client, endpoint, forceDiscovery);
    const { hasDrift } = await persistRobinhoodDiscovery(userId, connection, context, {
      maintenance: true,
    });
    return {
      ok: true,
      status: hasDrift ? "needs_review" : "connected",
      serverName: context.identity.name,
      serverVersion: context.identity.version,
      protocolVersion: context.protocolVersion,
      ...(hasDrift ? { errorCode: "mcp_tool_changed", errorPhase: "tool_review" as const } : {}),
    };
  } catch (error) {
    const normalized = classifyMcpError(error, { phase });
    if (normalized.code === "mcp_operation_in_progress") {
      await db.update(schema.robinhoodConnection)
        .set({ status: connection.status, updatedAt: new Date() })
        .where(and(
          eq(schema.robinhoodConnection.id, connection.id),
          eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
          eq(schema.robinhoodConnection.status, "verifying"),
        ));
    } else if (normalized.code !== "mcp_tool_changed") {
      await persistRobinhoodFailure(connection, normalized, phase, "verifying");
    }
    throw normalized;
  } finally {
    try {
      await client?.close().catch(error => log.warn({ err: error, connectionId: connection.id }, "Robinhood verification session close failed"));
    } finally {
      await lease.release();
    }
  }
}

/**
 * Test the authoritative Robinhood endpoint, TLS/transport, OAuth, MCP
 * initialization, protocol version, and server identity. Discovery is
 * performed as part of the test so a healthy transport alone can never leave
 * the connection in an operationally "ready" state without discovered tools.
 */
export async function testRobinhoodMcpConnection(userId: string) {
  const result = await verifyRobinhoodMcpConnection(userId, { reason: "manual_test" });
  return {
    ok: result.ok,
    status: result.status,
    serverName: result.serverName,
    serverVersion: result.serverVersion,
    protocolVersion: result.protocolVersion,
  };
}

function decodeToolResult(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (record["structuredContent"] !== undefined) return record["structuredContent"];
  if (!Array.isArray(record["content"])) return value;

  const jsonItems = record["content"]
    .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>) : null))
    .filter((item): item is Record<string, unknown> => Boolean(item));

  const explicitJson = jsonItems.find((item) => item["type"] === "json" && item["json"] !== undefined);
  if (explicitJson) return explicitJson["json"];

  const texts = jsonItems
    .filter((item) => item["type"] === "text" && typeof item["text"] === "string")
    .map((item) => item["text"] as string);
  if (texts.length === 1) {
    try {
      return JSON.parse(texts[0] as string) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

async function executeDiscoveredTool(tool: ExecutableTool, input: unknown): Promise<unknown> {
  if (!tool.execute) throw new Error("Discovered MCP tool has no executable adapter");
  const result = await tool.execute(input, {
    toolCallId: `application:${randomUUID()}`,
    messages: [],
  });
  if (result && typeof result === "object" && (result as Record<string, unknown>)["isError"] === true) {
    throw new McpError("mcp_server_unavailable", { status: 502 });
  }
  return decodeToolResult(result);
}

/**
 * Open a run-scoped MCP session for a user (§9.1). Discovers tools, classifies
 * them deny-by-default, records the discovery table, and exposes only reviewed
 * read tools to the model plus application-owned preview/mutation adapters.
 */
export async function createRobinhoodMcpSession(
  userId: string,
  options: RobinhoodMcpSessionOptions = {},
): Promise<RobinhoodMcpSession> {
  const connection = await getRobinhoodConnection(userId);
  if (!connection || !connection.encryptedTokenEnvelope || (!options.maintenance && connection.status !== "connected")) {
    throw robinhoodUnavailable(connection?.status);
  }
  if (options.maintenance && (connection.status === "pending" || connection.status === "revoked")) {
    throw robinhoodUnavailable(connection.status);
  }
  let client: MCPClient | undefined;
  try {
    const initialized = await initializeRobinhoodMcpClient(userId, connection);
    client = initialized.client;
    const { endpoint } = initialized;
    const authFingerprint = robinhoodConnectionAuthFingerprint(connection);
    const context = await collectRobinhoodDiscovery(connection, client, endpoint, false);
    const { hasDrift, sessionApprovedNames } = await persistRobinhoodDiscovery(userId, connection, context, {
      maintenance: options.maintenance === true,
      ...(options.approvedReadTools ? { approvedReadTools: options.approvedReadTools } : {}),
    });
    if (hasDrift && !options.maintenance) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    const approvedNames = sessionApprovedNames;

    const fingerprintByName = new Map(context.fingerprints.map((tool) => [tool.name, tool.fingerprint]));
    const { definitions, classified } = context;
    const discoveredTools = client.toolsFromDefinitions({ tools: definitions });
    const assertRuntimeToolAuthorization = async (name: string, risk: "read" | "application"): Promise<void> => {
      const [authorization] = await db
        .select({ currentConnection: schema.robinhoodConnection, currentTool: schema.mcpToolDiscovery })
        .from(schema.robinhoodConnection)
        .innerJoin(schema.mcpToolDiscovery, eq(schema.mcpToolDiscovery.connectionId, schema.robinhoodConnection.id))
        .where(and(eq(schema.robinhoodConnection.id, connection.id), eq(schema.robinhoodConnection.userId, userId), eq(schema.mcpToolDiscovery.toolName, name)))
        .limit(1);
      if (!authorization) throw new McpError("mcp_tool_changed", { status: 409 });
      const { currentConnection, currentTool } = authorization;
      const expectedFingerprint = fingerprintByName.get(name);
      if (
        !currentConnection.encryptedTokenEnvelope ||
        currentConnection.status !== "connected" ||
        currentConnection.configurationRevision !== connection.configurationRevision ||
        robinhoodConnectionAuthFingerprint(currentConnection) !== authFingerprint ||
        currentConnection.endpointOrigin !== endpoint.origin ||
        currentConnection.endpointPathHash !== endpoint.pathHash ||
        currentConnection.catalogRevision !== context.catalogRevision ||
        !expectedFingerprint ||
        currentTool.driftStatus !== "approved" ||
        currentTool.discoveredFingerprint !== expectedFingerprint ||
        currentTool.approvedFingerprint !== expectedFingerprint ||
        (risk === "read" &&
          (!currentConnection.enabled || currentTool.classification !== "read" || !currentTool.exposeToAgent))
      ) {
        throw new McpError("mcp_tool_changed", { status: 409 });
      }
    };

    const allowed = new Set(
      classified
        .filter(
          (item) =>
            item.classification.risk === "read" &&
            item.classification.exposeToAgent &&
            approvedNames.has(item.name),
        )
        .map((item) => item.name),
    );
    const definitionByName = new Map(definitions.map((definition) => [definition.name, definition]));
    const executionByToolCallId = new Map<string, ExternalToolExecutionTelemetry>();
    const metadataByModelName = new Map<string, ExternalToolRuntimeMetadata>();
    const readTools = Object.fromEntries(
      Object.entries(discoveredTools)
        .filter(([name]) => allowed.has(name))
        .map(([name, rawTool]) => {
          const executable = rawTool as ExecutableTool;
          const definition = definitionByName.get(name);
          const approvedFingerprint = fingerprintByName.get(name);
          if (!definition || !approvedFingerprint)
            throw new Error(`Robinhood MCP tool ${name} has no approved definition`);
          const toolLabel = name
            .replace(/[_-]+/g, " ")
            .replace(/\b\w/g, (letter) => letter.toUpperCase())
            .slice(0, 80);
          const runtimeMetadata: ExternalToolRuntimeMetadata = {
            connectionId: connection.id,
            catalogKey: "robinhood_trading",
            sourceToolName: name,
            modelToolName: name,
            approvedFingerprint,
            risk: "read",
            connectionLabel: "Robinhood Trading",
            toolLabel,
          };
          metadataByModelName.set(name, runtimeMetadata);
          return [
            name,
            {
              ...rawTool,
              metadata: {
                kind: "connected_source",
                connectionLabel: "Robinhood Trading",
                connectionType: "robinhood_trading",
                toolLabel,
              },
              toModelOutput: ({ output }: { output: unknown }) => connectedSourceModelOutput(output),
              execute: async (toolInput: unknown, executeOptions: unknown) => {
                const optionsRecord =
                  executeOptions && typeof executeOptions === "object"
                    ? (executeOptions as Record<string, unknown>)
                    : {};
                const toolCallId =
                  typeof optionsRecord["toolCallId"] === "string"
                    ? optionsRecord["toolCallId"]
                    : `robinhood-read:${randomUUID()}`;
                const serializedInput = JSON.stringify(toolInput) ?? "null";
                const startedAt = performance.now();
                const telemetry: ExternalToolExecutionTelemetry = {
                  ...runtimeMetadata,
                  toolCallId,
                  inputHash: createHash("sha256").update(serializedInput).digest("hex"),
                  inputBytes: Buffer.byteLength(serializedInput),
                  upstreamDurationMs: 0,
                };
                try {
                  await assertRuntimeToolAuthorization(name, "read");
                  if (!executable.execute) throw new Error(`Robinhood MCP tool ${name} has no executable adapter`);
                  const validatedInput = validateJsonSchemaInput(definition.inputSchema, toolInput);
                  if (!validatedInput.success) {
                    throw new McpError("mcp_tool_schema_invalid", { status: 422, cause: validatedInput.error });
                  }
                  const result = await executable.execute(validatedInput.value, executeOptions);
                  if (
                    result &&
                    typeof result === "object" &&
                    (result as Record<string, unknown>)["isError"] === true
                  ) {
                    throw new McpError("mcp_server_unavailable", { status: 502 });
                  }
                  const sanitized = sanitizeMcpResult(result, definition.outputSchema);
                  telemetry.upstreamDurationMs = Math.round(performance.now() - startedAt);
                  telemetry.outputHash = sanitized.hash;
                  telemetry.outputBytes = sanitized.sanitizedBytes;
                  telemetry.rawOutputBytes = sanitized.rawBytes;
                  telemetry.outputTruncated = sanitized.truncated;
                  telemetry.sanitizationSummary = sanitized.summary;
                  executionByToolCallId.set(toolCallId, telemetry);
                  return {
                    kind: "connected_source_result" as const,
                    source: { label: "Robinhood Trading", tool: toolLabel },
                    data: sanitized.data,
                    truncated: sanitized.truncated,
                  };
                } catch (error) {
                  const normalized = classifyMcpError(error, { phase: "tool_execution" });
                  telemetry.upstreamDurationMs = Math.round(performance.now() - startedAt);
                  telemetry.errorCode = normalized.code;
                  executionByToolCallId.set(toolCallId, telemetry);
                  throw normalized;
                }
              },
            },
          ];
        }),
    ) as Record<string, ExecutableTool>;

    const requireTool = (name: string, expectedWrapper?: string) => {
      const policy = reviewedRobinhoodMcpTools[name];
      if (!policy) throw new Error(`MCP tool ${name} is not in the reviewed registry`);
      if (expectedWrapper && policy.applicationWrapper !== expectedWrapper) {
        throw new Error(`MCP tool ${name} is not approved for wrapper ${expectedWrapper}`);
      }
      const tool = discoveredTools[name] as ExecutableTool | undefined;
      if (!tool) throw new Error(`Robinhood MCP did not discover expected tool ${name}`);
      return tool;
    };

    return {
      connection,
      client,
      readTools,
      approvedReadTools: context.fingerprints
        .filter((tool) => allowed.has(tool.name))
        .map((tool) => ({ name: tool.name, approvedFingerprint: tool.fingerprint })),
      registry: { metadataByModelName, executionByToolCallId },
      classified: classified,
      async callReadTool(name: string, input: unknown): Promise<unknown> {
        const policy = reviewedRobinhoodMcpTools[name];
        if (!policy || policy.risk !== "read" || !approvedNames.has(name))
          throw new Error(`MCP tool ${name} is not an approved read operation`);
        await assertRuntimeToolAuthorization(name, "read");
        return executeDiscoveredTool(requireTool(name), input);
      },
      async callApplicationTool(name: string, wrapper: string, input: unknown): Promise<unknown> {
        const policy = reviewedRobinhoodMcpTools[name];
        if (!policy || !approvedNames.has(name) || (policy.risk !== "preview" && policy.risk !== "side_effect")) {
          throw new Error(`MCP tool ${name} is not approved for application-owned mutation/preview use`);
        }
        await assertRuntimeToolAuthorization(name, "application");
        if (name === "place_equity_order" || name === "place_option_order" || name === "place_crypto_order") {
          const definition = definitionByName.get(name);
          const properties = definition?.inputSchema["properties"];
          if (
            !definition || !properties || typeof properties !== "object" ||
            !input || typeof input !== "object" ||
            Object.keys(input).some((key) => !Object.hasOwn(properties, key))
          ) {
            throw new McpError("mcp_tool_schema_invalid", { status: 422 });
          }
          const validated = validateJsonSchemaInput(definition.inputSchema, input);
          if (!validated.success) throw new McpError("mcp_tool_schema_invalid", { status: 422, cause: validated.error });
        }
        return executeDiscoveredTool(requireTool(name, wrapper), input);
      },
    };
  } catch (error) {
    await client?.close().catch(cause => log.warn({ err: cause, connectionId: connection.id }, "Robinhood session close failed"));
    const normalized = classifyMcpError(error, { phase: "initialize" });
    // Discovery drift was already persisted; a stale snapshot conflict is not provider drift.
    if (normalized.code !== "mcp_tool_changed" && normalized.code !== "mcp_operation_in_progress") {
      await persistRobinhoodFailure(connection, normalized, "initialize", connection.status);
    }
    throw normalized;
  }
}
