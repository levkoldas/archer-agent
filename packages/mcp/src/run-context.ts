import { createHash } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import type { ToolSet } from "ai";
import { getCatalogEntry, MCP_CATALOG_REVISION } from "./catalog.js";
import { McpError, asMcpError } from "./errors.js";
import {
  getConnectionsByIds,
  insertRunSnapshot,
  listConnectionTools,
  listEnabledConnections,
  listRunSnapshots,
  markConnectionState,
  replaceDiscoveredTools,
  type McpConnectionRow,
  type McpRunSnapshotRow,
} from "./repository.js";
import { mcpToolDefinitionSchema, mcpToolRiskSchema, type McpToolDefinition } from "./schemas.js";
import { McpRemoteSession } from "./session.js";
import { fingerprintTool, fingerprintToolManifest, fingerprintToolSet } from "./tool-fingerprint.js";
import {
  createExternalTool,
  type ExternalToolExecutionTelemetry,
  type ExternalToolRuntimeMetadata,
} from "./tool-adapter.js";
import { evaluateToolPolicy } from "./tool-policy.js";
import { modelToolName } from "./service.js";

const snapshotToolSchema = z.object({
  name: z.string(),
  modelToolName: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  icons: z.array(z.record(z.string(), z.unknown())).optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  annotations: z.record(z.string(), z.unknown()).optional(),
  execution: z.record(z.string(), z.unknown()).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
  approvedFingerprint: z.string(),
  risk: mcpToolRiskSchema,
});
type SnapshotTool = z.infer<typeof snapshotToolSchema>;
const runManifestSchema = z.array(z.object({ connectionId: z.string().uuid() }));
const EMPTY_FINGERPRINT = fingerprintToolSet([]);

export type ConnectedSourceSummary = {
  label: string;
  type: string;
  toolLabels: string[];
  status: "available" | "unavailable";
  errorCode?: string;
};

export type McpRunContext = {
  tools: ToolSet;
  connectedSources: ConnectedSourceSummary[];
  registry: {
    metadataByModelName: ReadonlyMap<string, ExternalToolRuntimeMetadata>;
    executionByToolCallId: Map<string, ExternalToolExecutionTelemetry>;
  };
  close(): Promise<void>;
};

function toolLabel(name: string): string {
  return name
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .slice(0, 80);
}

async function mapConcurrent<T, R>(
  values: readonly T[],
  concurrency: number,
  fn: (value: T) => Promise<R>,
): Promise<R[]> {
  const output = new Array<R>(values.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < values.length) {
      const index = next;
      next += 1;
      const value = values[index];
      if (value !== undefined) output[index] = await fn(value);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()));
  return output;
}

async function currentSnapshotTools(
  connection: McpConnectionRow,
  session: McpRemoteSession,
  signal?: AbortSignal,
): Promise<{ tools: SnapshotTool[]; discoveryFingerprint: string; needsReview: boolean }> {
  const definitions = await session.discover(false);
  const identity = session.serverIdentity;
  const catalog = connection.catalogKey ? getCatalogEntry(connection.catalogKey) : undefined;
  const records = definitions.map((definition) => {
    const decision = evaluateToolPolicy(definition, catalog);
    const fingerprint = fingerprintTool(definition, {
      ...(identity.name !== undefined ? { serverName: identity.name } : {}),
      ...(identity.version !== undefined ? { serverVersion: identity.version } : {}),
      serverInfo: identity.serverInfo,
      ...(identity.protocolVersion !== undefined ? { protocolVersion: identity.protocolVersion } : {}),
      serverCapabilities: identity.capabilities,
      endpointOrigin: connection.endpointOrigin,
      endpointPathHash: connection.endpointPathHash,
      policyRevision: decision.policyRevision,
    });
    return {
      definition,
      fingerprint,
      fingerprints: fingerprintToolManifest(definition),
      modelToolName: modelToolName(connection.id, definition.name),
      decision,
      sourceReviewed: Boolean(catalog),
    };
  });
  const uniqueNames = new Set(records.map((record) => record.modelToolName));
  if (uniqueNames.size !== records.length) throw new McpError("mcp_tool_schema_invalid", { status: 422 });
  const discoveryFingerprint = fingerprintToolSet(
    records.map((record) => ({ name: record.definition.name, fingerprint: record.fingerprint })),
  );
  signal?.throwIfAborted();
  const persisted = await replaceDiscoveredTools(connection.id, records, {
    fingerprint: discoveryFingerprint,
    previousFingerprint: connection.discoveryFingerprint,
    configurationRevision: connection.configurationRevision,
    authFingerprint: connection.authFingerprint,
    endpointOrigin: connection.endpointOrigin,
    endpointPathHash: connection.endpointPathHash,
    catalogRevision: connection.catalogRevision,
    serverName: identity.name ?? null,
    serverVersion: identity.version ?? null,
    protocolVersion: identity.protocolVersion ?? null,
    capabilityMetadata: identity.capabilities,
  });
  const rows = await listConnectionTools(connection.id);
  const byName = new Map(definitions.map((definition) => [definition.name, definition]));
  const fingerprintByName = new Map(records.map((record) => [record.definition.name, record.fingerprint]));
  const approved = rows
    .filter(
      (row) =>
        row.enabled &&
        row.permission === "allow_read" &&
        row.risk === "read" &&
        row.driftStatus === "approved" &&
        fingerprintByName.get(row.toolName) === row.discoveredFingerprint &&
        row.approvedFingerprint === row.discoveredFingerprint,
    )
    .map((row): SnapshotTool | undefined => {
      const definition = byName.get(row.toolName);
      if (!definition || !row.approvedFingerprint || !row.modelToolName) return undefined;
      return {
        name: definition.name,
        modelToolName: row.modelToolName,
        ...(definition.title ? { title: definition.title } : {}),
        ...(definition.description ? { description: definition.description } : {}),
        ...(definition.icons ? { icons: definition.icons } : {}),
        inputSchema: definition.inputSchema,
        ...(definition.outputSchema !== undefined ? { outputSchema: definition.outputSchema } : {}),
        ...(definition.annotations ? { annotations: definition.annotations } : {}),
        ...(definition.execution ? { execution: definition.execution } : {}),
        ...(definition._meta ? { meta: definition._meta } : {}),
        approvedFingerprint: row.approvedFingerprint,
        risk: row.risk,
      };
    })
    .filter((value): value is SnapshotTool => Boolean(value));
  return {
    tools: approved,
    discoveryFingerprint,
    needsReview:
      persisted.changed ||
      rows.some(
        (row) =>
          row.driftStatus === "changed" ||
          row.driftStatus === "unreviewed" ||
          (row.driftStatus === "removed" && !row.approvedAt),
      ),
  };
}

function definitionFromSnapshot(tool: SnapshotTool): McpToolDefinition {
  return mcpToolDefinitionSchema.parse({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    icons: tool.icons,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    annotations: tool.annotations,
    execution: tool.execution,
    _meta: tool.meta,
  });
}

export async function createMcpRunContext(input: {
  userId: string;
  runId: string;
  abortSignal?: AbortSignal;
}): Promise<McpRunContext> {
  const existingSnapshots = await listRunSnapshots(input.runId);
  const sourceRows: Array<{ connection: McpConnectionRow; snapshot?: McpRunSnapshotRow }> = [];
  const unavailableSources: ConnectedSourceSummary[] = [];
  if (existingSnapshots.length > 0) {
    const genericSnapshots = existingSnapshots.filter((item) => item.driver === "generic");
    const byConnectionId = new Map(genericSnapshots.map((snapshot) => [snapshot.sourceConnectionId, snapshot]));
    const manifest = existingSnapshots.find((item) => item.driver === "generic_manifest");
    const parsedManifest = runManifestSchema.safeParse(manifest?.approvedToolsSnapshot);
    const selectedIds = parsedManifest.success
      ? parsedManifest.data.map((item) => item.connectionId)
      : genericSnapshots.map((snapshot) => snapshot.sourceConnectionId);
    // Resolve every selected connection in one query instead of one SELECT per
    // connection (N+1 fix for snapshot restoration).
    const connectionsById = await getConnectionsByIds(selectedIds);
    for (const connectionId of selectedIds) {
      const snapshot = byConnectionId.get(connectionId);
      const connection = connectionsById.get(connectionId);
      if (!snapshot) {
        unavailableSources.push({
          label: connection?.userId === input.userId ? connection.label : "Connected source",
          type: connection?.userId === input.userId ? (connection.catalogKey ?? "custom") : "custom",
          toolLabels: [],
          status: "unavailable",
          errorCode: "mcp_server_unavailable",
        });
      } else if (
        connection &&
        connection.userId === input.userId &&
        !connection.deletedAt &&
        connection.status !== "revoked"
      ) {
        sourceRows.push({ connection, snapshot });
      } else {
        unavailableSources.push({
          label: snapshot.labelSnapshot,
          type: snapshot.catalogKeySnapshot ?? "custom",
          toolLabels: [],
          status: "unavailable",
          errorCode: "mcp_server_unavailable",
        });
      }
    }
  } else {
    const selected = (await listEnabledConnections(input.userId)).slice(0, getEnv().MCP_MAX_ENABLED_CONNECTIONS);
    await insertRunSnapshot({
      runId: input.runId,
      connectionId: null,
      sourceConnectionId: input.runId,
      driver: "generic_manifest",
      labelSnapshot: "Generic MCP run selection",
      sourceSnapshot: "system",
      catalogKeySnapshot: null,
      endpointOriginSnapshot: "",
      endpointUrlHashSnapshot: EMPTY_FINGERPRINT,
      endpointPathHashSnapshot: EMPTY_FINGERPRINT,
      authFingerprintSnapshot: EMPTY_FINGERPRINT,
      catalogRevisionSnapshot: MCP_CATALOG_REVISION,
      configurationRevisionSnapshot: 0,
      discoveryFingerprintSnapshot: EMPTY_FINGERPRINT,
      statusSnapshot: "selected",
      approvedToolsSnapshot: selected.map((connection) => ({ connectionId: connection.id })),
    });
    for (const connection of selected) sourceRows.push({ connection });
  }

  const sessions: McpRemoteSession[] = [];
  const executionByToolCallId = new Map<string, ExternalToolExecutionTelemetry>();
  const loaded = await mapConcurrent(
    sourceRows,
    getEnv().MCP_INITIALIZATION_CONCURRENCY,
    async ({ connection, snapshot }) => {
      let session: McpRemoteSession | undefined;
      let initializationAttempted = false;
      try {
        input.abortSignal?.throwIfAborted();
        if (snapshot && snapshot.statusSnapshot !== "connected") {
          const errorCode = snapshot.statusSnapshot.startsWith("mcp_") ? snapshot.statusSnapshot : "mcp_tool_changed";
          return {
            connection,
            source: {
              label: snapshot.labelSnapshot,
              type: snapshot.catalogKeySnapshot ?? "custom",
              toolLabels: [],
              status: "unavailable" as const,
              errorCode,
            },
          };
        }
        if (
          snapshot &&
          (snapshot.configurationRevisionSnapshot !== connection.configurationRevision ||
            snapshot.authFingerprintSnapshot !== connection.authFingerprint ||
            snapshot.endpointOriginSnapshot !== connection.endpointOrigin ||
            snapshot.endpointUrlHashSnapshot !== connection.endpointUrlHash ||
            snapshot.endpointPathHashSnapshot !== connection.endpointPathHash ||
            snapshot.catalogRevisionSnapshot !== connection.catalogRevision)
        ) {
          throw new McpError("mcp_tool_changed", { status: 409 });
        }
        if (!connection.enabled || connection.status !== "connected") {
          throw new McpError(
            connection.status === "refresh_required"
              ? "mcp_auth_required"
              : connection.status === "needs_review"
                ? "mcp_tool_changed"
                : "mcp_server_unavailable",
            { status: 409 },
          );
        }
        const runConnection: McpConnectionRow = snapshot
          ? {
              ...connection,
              label: snapshot.labelSnapshot,
              source: snapshot.sourceSnapshot === "catalog" ? "catalog" : "custom",
              catalogKey: snapshot.catalogKeySnapshot,
            }
          : connection;
        initializationAttempted = true;
        session = await McpRemoteSession.connect(connection, input.abortSignal);
        const current = await currentSnapshotTools(connection, session, input.abortSignal);
        // Discovery has already persisted any actual provider drift. A stale
        // run snapshot alone must not change the connection's current health.
        initializationAttempted = false;
        const discoveryFingerprint = current.discoveryFingerprint;
        let snapshotTools: SnapshotTool[];
        if (snapshot) {
          if (current.needsReview || discoveryFingerprint !== snapshot.discoveryFingerprintSnapshot) {
            throw new McpError("mcp_tool_changed", { status: 409 });
          }
          snapshotTools = snapshotToolSchema.array().parse(snapshot.approvedToolsSnapshot);
        } else {
          snapshotTools = current.tools;
          const drifted =
            current.needsReview ||
            Boolean(connection.discoveryFingerprint && connection.discoveryFingerprint !== discoveryFingerprint);
          if (drifted) {
            snapshotTools = [];
          }
          await insertRunSnapshot({
            runId: input.runId,
            connectionId: connection.id,
            sourceConnectionId: connection.id,
            driver: "generic",
            labelSnapshot: connection.label,
            sourceSnapshot: connection.source,
            catalogKeySnapshot: connection.catalogKey,
            endpointOriginSnapshot: connection.endpointOrigin,
            endpointUrlHashSnapshot: connection.endpointUrlHash,
            endpointPathHashSnapshot: connection.endpointPathHash,
            authFingerprintSnapshot: connection.authFingerprint,
            catalogRevisionSnapshot: connection.catalogRevision,
            configurationRevisionSnapshot: connection.configurationRevision,
            discoveryFingerprintSnapshot: discoveryFingerprint,
            serverNameSnapshot: session.serverIdentity.name,
            serverVersionSnapshot: session.serverIdentity.version,
            protocolVersionSnapshot: session.serverIdentity.protocolVersion,
            statusSnapshot: drifted ? "needs_review" : connection.status,
            approvedToolsSnapshot: snapshotTools,
          });
          if (drifted) throw new McpError("mcp_tool_changed", { status: 409 });
        }
        sessions.push(session);
        const source: ConnectedSourceSummary = {
          label: runConnection.label,
          type: runConnection.catalogKey ?? "custom",
          toolLabels: [],
          status: "available",
        };
        return {
          connection: runConnection,
          session,
          tools: snapshotTools,
          source,
        };
      } catch (error) {
        if (session) await session.close().catch(() => process.emitWarning("MCP run session cleanup failed"));
        const normalized = asMcpError(error);
        if (initializationAttempted && !input.abortSignal?.aborted && normalized.code !== "mcp_operation_in_progress") {
          const failedAt = new Date();
          await markConnectionState(connection.id, connection.configurationRevision, {
            status:
              normalized.code === "mcp_tool_changed"
                ? "needs_review"
                : normalized.code === "mcp_auth_required"
                  ? "refresh_required"
                  : "unhealthy",
            ...(normalized.code === "mcp_tool_changed" ? { enabled: false } : {}),
            lastErrorCode: normalized.code,
            lastErrorPhase: normalized.phase,
            lastErrorHttpStatus: normalized.httpStatus,
            lastErrorAt: failedAt,
            lastTestedAt: failedAt,
            ...(normalized.code === "mcp_tool_changed" ? { lastDriftAt: failedAt } : {}),
          }).catch(() => undefined);
        }
        if (!snapshot && !input.abortSignal?.aborted) {
          await insertRunSnapshot({
            runId: input.runId,
            connectionId: connection.id,
            sourceConnectionId: connection.id,
            driver: "generic",
            labelSnapshot: connection.label,
            sourceSnapshot: connection.source,
            catalogKeySnapshot: connection.catalogKey,
            endpointOriginSnapshot: connection.endpointOrigin,
            endpointUrlHashSnapshot: connection.endpointUrlHash,
            endpointPathHashSnapshot: connection.endpointPathHash,
            authFingerprintSnapshot: connection.authFingerprint,
            catalogRevisionSnapshot: connection.catalogRevision,
            configurationRevisionSnapshot: connection.configurationRevision,
            discoveryFingerprintSnapshot: connection.discoveryFingerprint ?? EMPTY_FINGERPRINT,
            serverNameSnapshot: connection.serverName,
            serverVersionSnapshot: connection.serverVersion,
            protocolVersionSnapshot: connection.protocolVersion,
            statusSnapshot: normalized.code,
            approvedToolsSnapshot: [],
          }).catch(() => undefined);
        }
        return {
          connection,
          source: {
            label: snapshot?.labelSnapshot ?? connection.label,
            type: snapshot?.catalogKeySnapshot ?? connection.catalogKey ?? "custom",
            toolLabels: [],
            status: "unavailable" as const,
            errorCode: normalized.code,
          },
        };
      }
    },
  );

  try {
    input.abortSignal?.throwIfAborted();
    const tools: ToolSet = {};
    const metadataByModelName = new Map<string, ExternalToolRuntimeMetadata>();
    let exposed = 0;
    for (const item of loaded) {
      if (!("session" in item) || !item.session || !("tools" in item) || !item.tools) continue;
      if (item.tools.length === 0 || exposed + item.tools.length > getEnv().MCP_MAX_TOOLS_PER_RUN) {
        item.source.status = "unavailable";
        item.source.errorCode = item.tools.length === 0 ? "mcp_no_eligible_tools" : "mcp_tool_limit";
        await item.session.close().catch(() => process.emitWarning("Unused MCP run session cleanup failed"));
        continue;
      }
      for (const snapshotTool of item.tools) {
        if (tools[snapshotTool.modelToolName]) throw new McpError("mcp_tool_schema_invalid", { status: 409 });
        const definition = definitionFromSnapshot(snapshotTool);
        const created = createExternalTool({
          connection: item.connection,
          definition,
          modelToolName: snapshotTool.modelToolName,
          approvedFingerprint: snapshotTool.approvedFingerprint,
          risk: snapshotTool.risk,
          session: item.session,
          executionByToolCallId,
        });
        tools[snapshotTool.modelToolName] = created;
        item.source.toolLabels.push(toolLabel(snapshotTool.name));
        metadataByModelName.set(snapshotTool.modelToolName, {
          connectionId: item.connection.id,
          catalogKey: item.connection.catalogKey,
          sourceToolName: snapshotTool.name,
          modelToolName: snapshotTool.modelToolName,
          approvedFingerprint: snapshotTool.approvedFingerprint,
          risk: snapshotTool.risk,
          connectionLabel: item.connection.label,
          toolLabel: toolLabel(snapshotTool.name),
        });
        exposed += 1;
      }
    }
    return {
      tools,
      connectedSources: [...loaded.map((item) => item.source), ...unavailableSources],
      registry: { metadataByModelName, executionByToolCallId },
      async close() {
        await Promise.allSettled(sessions.map((session) => session.close()));
      },
    };
  } catch (error) {
    await Promise.allSettled(sessions.map((session) => session.close()));
    throw error;
  }
}

export function mergeToolSetsOrThrow(...sets: readonly ToolSet[]): ToolSet {
  const merged: ToolSet = {};
  for (const set of sets) {
    for (const [name, tool] of Object.entries(set)) {
      if (merged[name]) throw new Error(`Tool namespace collision: ${name}`);
      merged[name] = tool;
    }
  }
  return merged;
}

export async function recordRobinhoodRunSnapshot(input: {
  runId: string;
  connectionId: string;
  label: string;
  endpointOrigin: string;
  endpointPathHash: string;
  authFingerprint: string;
  catalogRevision: string;
  configurationRevision: number;
  discoveryFingerprint: string;
  serverName?: string | null;
  serverVersion?: string | null;
  protocolVersion?: string | null;
  approvedTools: unknown[];
  status?: string;
}): Promise<void> {
  await insertRunSnapshot({
    runId: input.runId,
    connectionId: input.connectionId,
    sourceConnectionId: input.connectionId,
    driver: "robinhood",
    labelSnapshot: input.label,
    sourceSnapshot: "catalog",
    catalogKeySnapshot: "robinhood_trading",
    endpointOriginSnapshot: input.endpointOrigin,
    endpointUrlHashSnapshot: createHash("sha256").update(new URL(getEnv().ROBINHOOD_MCP_URL).href).digest("hex"),
    endpointPathHashSnapshot: input.endpointPathHash,
    authFingerprintSnapshot: input.authFingerprint,
    catalogRevisionSnapshot: input.catalogRevision,
    configurationRevisionSnapshot: input.configurationRevision,
    discoveryFingerprintSnapshot: input.discoveryFingerprint,
    serverNameSnapshot: input.serverName ?? null,
    serverVersionSnapshot: input.serverVersion ?? null,
    protocolVersionSnapshot: input.protocolVersion ?? null,
    statusSnapshot: input.status ?? "connected",
    approvedToolsSnapshot: input.approvedTools,
  });
}
