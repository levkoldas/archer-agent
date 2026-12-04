import { createHash, randomUUID } from "node:crypto";
import { getEnv, MCP_LIMITS } from "@robinhood-agent/config";
import { getCatalogEntry, isCurrentCatalogBinding, MCP_CATALOG, MCP_CATALOG_REVISION } from "./catalog.js";
import { credentialFingerprint, encryptCredentialEnvelope } from "./credential-envelope.js";
import { McpError, classifyMcpError, type McpErrorPhase } from "./errors.js";
import {
  approveConnectionTools,
  countConnections,
  getConnection,
  getConnectionByCatalogKey,
  insertConnection,
  listConnectionTools,
  listConnections,
  listConnectionsWithCounts,
  markConnectionState,
  publicConnection,
  publicTool,
  replaceDiscoveredTools,
  resetConnectionTools,
  resolveConnectionReviewState,
  softDeleteConnection,
  updateConnectionCas,
  updateConnectionCasWithPrevious,
  type McpConnectionRow,
  type McpConnectionToolRow,
} from "./repository.js";
import {
  connectCatalogSchema,
  createCustomConnectionSchema,
  updateConnectionSchema,
  updateConnectionToolsSchema,
  type CredentialInput,
} from "./schemas.js";
import { McpRemoteSession } from "./session.js";
import { fingerprintTool, fingerprintToolManifest, fingerprintToolSet } from "./tool-fingerprint.js";
import { evaluateToolPolicy } from "./tool-policy.js";
import { validateRemoteUrl } from "./url-policy.js";
import { bestEffortRevokeOAuth } from "./oauth-provider.js";
import { invalidateDiscoveryCache } from "./discovery-cache.js";
import { acquireMaintenanceLock } from "./maintenance-lock.js";
import {
  deriveCredentialState,
  deriveOperationalState,
  isStaleVerifying,
  type OperationalState,
} from "./connection-state.js";

export function modelToolName(connectionId: string, sourceToolName: string): string {
  const shortId = createHash("sha256").update(connectionId).digest("hex").slice(0, 12);
  const sanitized = sourceToolName
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 32);
  if (!sanitized) throw new McpError("mcp_tool_schema_invalid");
  const sourceHash = createHash("sha256").update(sourceToolName).digest("hex").slice(0, 10);
  const name = `mcp__${shortId}__${sanitized}__${sourceHash}`;
  if (name.length > MCP_LIMITS.modelToolNameLength) throw new McpError("mcp_tool_schema_invalid");
  return name;
}

function hasUnresolvedToolReview(tools: readonly McpConnectionToolRow[]): boolean {
  return tools.some(
    (tool) =>
      tool.driftStatus === "changed" ||
      tool.driftStatus === "unreviewed" ||
      (tool.driftStatus === "removed" && !tool.approvedAt),
  );
}

function connectionDisplayStatus(row: McpConnectionRow) {
  if (row.status === "pending" && Date.now() - row.updatedAt.getTime() >= getEnv().MCP_OAUTH_FLOW_TTL_SECONDS * 1_000) {
    return "setup_expired" as const;
  }
  if (row.status === "verifying" && isStaleVerifying(row.updatedAt)) {
    return "unhealthy" as const;
  }
  return row.status === "connected"
    ? ("ready" as const)
    : row.status === "pending"
      ? ("connecting" as const)
      : row.status;
}

function connectionToolMetrics(tools: readonly McpConnectionToolRow[]) {
  const discoveredToolCount = tools.filter((tool) => Boolean(tool.discoveredFingerprint) && !tool.removedAt).length;
  const eligibleReadToolCount = tools.filter(
    (tool) =>
      tool.risk === "read" && tool.permission !== "blocked" && !tool.removedAt && Boolean(tool.discoveredFingerprint),
  ).length;
  return {
    discoveredToolCount,
    eligibleReadToolCount,
    approvedReadToolCount: tools.filter(
      (tool) =>
        tool.enabled &&
        tool.permission === "allow_read" &&
        tool.risk === "read" &&
        tool.driftStatus === "approved" &&
        !tool.removedAt &&
        tool.approvedFingerprint === tool.discoveredFingerprint,
    ).length,
    changedToolCount: tools.filter(
      (tool) => tool.driftStatus === "changed" || tool.driftStatus === "unreviewed" || tool.driftStatus === "removed",
    ).length,
  };
}

type ConnectionCounts = ReturnType<typeof connectionToolMetrics>;

function publicConnectionView(
  row: McpConnectionRow & Partial<ConnectionCounts>,
  tools: readonly McpConnectionToolRow[],
) {
  const catalog = row.catalogKey ? getCatalogEntry(row.catalogKey) : undefined;
  // Aggregate rows carry SQL-computed counts (C-17); detail rows compute from
  // the loaded tool set. Both feed the same named predicates.
  const counts: ConnectionCounts =
    tools.length === 0 && row.discoveredToolCount !== undefined
      ? {
          discoveredToolCount: row.discoveredToolCount,
          eligibleReadToolCount: row.eligibleReadToolCount ?? 0,
          approvedReadToolCount: row.approvedReadToolCount ?? 0,
          changedToolCount: row.changedToolCount ?? 0,
        }
      : connectionToolMetrics(tools);
  const status = connectionDisplayStatus(row);
  const setupExpired = status === "setup_expired";
  const credentialConfigured = row.authType === "none" || Boolean(row.encryptedCredentialEnvelope);
  const staleVerifying = row.status === "verifying" && isStaleVerifying(row.updatedAt);
  const operationalState: OperationalState = deriveOperationalState({
    status: staleVerifying ? "unhealthy" : row.status,
    setupExpired,
    enabled: row.enabled,
    credentialConfigured,
    lastDiscoveredAt: row.lastDiscoveredAt,
    lastHealthyAt: row.lastHealthyAt,
    approvedReadToolCount: counts.approvedReadToolCount,
    eligibleReadToolCount: counts.eligibleReadToolCount,
  });
  return {
    ...publicConnection(row),
    driver: "remote_mcp" as const,
    name: row.label,
    publisher: catalog?.publisher ?? null,
    description: catalog?.purpose ?? "Custom remote MCP endpoint.",
    connectionStatus: row.status,
    status,
    operationalState,
    credentialState: deriveCredentialState({ status: row.status, configured: credentialConfigured }),
    policyReviewedReadToolCount: 0,
    ...counts,
    availableActions: {
      configure: true,
      enable: operationalState === "ready_disabled",
      disable: row.enabled,
      reconnect: row.authType !== "none" && (row.status === "refresh_required" || row.status === "pending"),
      retry:
        row.status === "unhealthy" ||
        row.status === "error" ||
        row.status === "refresh_required" ||
        (row.status === "connected" && !row.lastDiscoveredAt),
      rediscover: row.status !== "pending" && row.status !== "revoked" && row.status !== "verifying",
      delete: true,
    },
  };
}

type McpConnectionDetail = {
  connection: ReturnType<typeof publicConnectionView>;
  tools: ReturnType<typeof publicTool>[];
};

async function credentialFields(input: {
  credential: CredentialInput;
  userId: string;
  connectionId: string;
  endpointOrigin: string;
}): Promise<
  Pick<
    McpConnectionRow,
    "authType" | "authConfig" | "encryptedCredentialEnvelope" | "credentialKid" | "authFingerprint"
  >
> {
  const { credential } = input;
  if (credential.type === "none") {
    return {
      authType: "none",
      authConfig: {},
      encryptedCredentialEnvelope: null,
      credentialKid: null,
      authFingerprint: credentialFingerprint({
        connectionId: input.connectionId,
        endpointOrigin: input.endpointOrigin,
        authType: "none",
      }),
    };
  }
  if (credential.type === "oauth2") {
    return {
      authType: "oauth2",
      authConfig: { ...(credential.issuer ? { issuer: credential.issuer } : {}), scopes: credential.scopes },
      encryptedCredentialEnvelope: null,
      credentialKid: null,
      authFingerprint: credentialFingerprint({
        connectionId: input.connectionId,
        endpointOrigin: input.endpointOrigin,
        authType: "oauth2",
        ...(credential.issuer !== undefined ? { secret: credential.issuer } : {}),
      }),
    };
  }
  const authFingerprint = credentialFingerprint({
    connectionId: input.connectionId,
    endpointOrigin: input.endpointOrigin,
    authType: credential.type,
    ...(credential.type === "api_key_header" ? { headerName: credential.headerName } : {}),
    secret: credential.token,
  });
  const envelopeBase = {
    version: 1,
    userId: input.userId,
    connectionId: input.connectionId,
    endpointOrigin: input.endpointOrigin,
    authFingerprint,
    token: credential.token,
    issuedAt: new Date().toISOString(),
  } as const;
  const encrypted = await encryptCredentialEnvelope(
    credential.type === "api_key_header"
      ? { ...envelopeBase, type: "api_key_header", headerName: credential.headerName }
      : { ...envelopeBase, type: "bearer" },
  );
  return {
    authType: credential.type,
    authConfig: credential.type === "api_key_header" ? { headerName: credential.headerName } : {},
    encryptedCredentialEnvelope: encrypted.envelope,
    credentialKid: encrypted.kid,
    authFingerprint,
  };
}

async function enforceSavedLimit(userId: string): Promise<void> {
  if ((await countConnections(userId)).saved >= getEnv().MCP_MAX_SAVED_CONNECTIONS) {
    throw new McpError("mcp_connection_limit", { status: 409 });
  }
}

class McpConnectionService {
  async list(userId: string) {
    const rows = await listConnectionsWithCounts(userId);
    const attention = { needsReview: 0, refreshRequired: 0, setupExpired: 0, unhealthy: 0 };
    const connections: ReturnType<typeof publicConnectionView>[] = [];
    for (const row of rows) {
      const status = connectionDisplayStatus(row);
      if (status === "needs_review") attention.needsReview += 1;
      if (status === "refresh_required") attention.refreshRequired += 1;
      if (status === "setup_expired") attention.setupExpired += 1;
      if (status === "unhealthy" || status === "error") attention.unhealthy += 1;
      // Aggregate counts come from one SQL query (C-17); no per-connection
      // manifest loads on the list view.
      connections.push(publicConnectionView(row, []));
    }
    return {
      catalogRevision: MCP_CATALOG_REVISION,
      catalog: MCP_CATALOG.map((entry) => ({
        ...entry,
        endpointUrl: new URL(entry.endpointUrl).origin,
        configured: rows.some((row) => row.catalogKey === entry.key),
      })),
      connections,
      attention,
      limits: {
        saved: getEnv().MCP_MAX_SAVED_CONNECTIONS,
        enabled: getEnv().MCP_MAX_ENABLED_CONNECTIONS,
        customApprovedTools: getEnv().MCP_MAX_CUSTOM_APPROVED_TOOLS,
      },
    };
  }

  async get(userId: string, connectionId: string): Promise<McpConnectionDetail> {
    const row = await getConnection(userId, connectionId);
    const tools = await listConnectionTools(row.id);
    return { connection: publicConnectionView(row, tools), tools: tools.map(publicTool) };
  }

  /** Full canonical manifest history for review (C-02): every tool's persisted
   *  manifest, decomposed fingerprints, approval state, and drift status. */
  async manifestHistory(userId: string, connectionId: string) {
    const row = await getConnection(userId, connectionId);
    const tools = await listConnectionTools(row.id);
    return {
      connectionId: row.id,
      configurationRevision: row.configurationRevision,
      discoveryFingerprint: row.discoveryFingerprint,
      tools: tools.map((tool) => ({
        ...publicTool(tool),
        manifest: tool.manifestJson,
      })),
    };
  }

  /** Bounded structured diagnostics (C-19) for one connection. */
  async diagnostics(userId: string, connectionId: string) {
    const row = await getConnection(userId, connectionId);
    return {
      connectionId: row.id,
      configurationRevision: row.configurationRevision,
      lastErrorCode: row.lastErrorCode,
      lastErrorPhase: row.lastErrorPhase,
      lastErrorHttpStatus: row.lastErrorHttpStatus,
      lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
      lastHealthyAt: row.lastHealthyAt?.toISOString() ?? null,
      lastDiscoveredAt: row.lastDiscoveredAt?.toISOString() ?? null,
      lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
      credentialExpiresAt: row.credentialExpiresAt?.toISOString() ?? null,
      credentialLastRotatedAt: row.credentialLastRotatedAt?.toISOString() ?? null,
      credentialRotationDueAt: row.credentialRotationDueAt?.toISOString() ?? null,
      credentialSource: row.credentialSource ?? null,
    };
  }

  async createCustom(userId: string, raw: unknown) {
    await enforceSavedLimit(userId);
    const input = createCustomConnectionSchema.parse(raw);
    const endpoint = await validateRemoteUrl(input.endpointUrl);
    if (endpoint.url.search) throw new McpError("mcp_url_not_allowed", { status: 422 });
    if ((await listConnections(userId)).some((connection) => connection.endpointUrlHash === endpoint.endpointUrlHash)) {
      throw new McpError("mcp_duplicate_connection", { status: 409 });
    }
    const id = randomUUID();
    const credentials = await credentialFields({
      credential: input.credential,
      userId,
      connectionId: id,
      endpointOrigin: endpoint.origin,
    });
    const row = await insertConnection(
      {
        id,
        userId,
        source: "custom",
        catalogKey: null,
        label: input.displayName,
        endpointUrl: endpoint.url.href,
        endpointUrlHash: endpoint.endpointUrlHash,
        endpointOrigin: endpoint.origin,
        endpointPathHash: endpoint.pathHash,
        transport: "streamable_http",
        catalogRevision: "custom-v1",
        enabled: false,
        status: input.credential.type === "oauth2" ? "pending" : "connected",
        ...credentials,
        credentialUpdatedAt: input.credential.type === "none" ? null : new Date(),
        connectedAt: input.credential.type === "oauth2" ? null : new Date(),
      },
      getEnv().MCP_MAX_SAVED_CONNECTIONS,
    );
    if (input.credential.type !== "oauth2") {
      try {
        await this.discover(userId, row.id, true);
      } catch (error) {
        await softDeleteConnection(row).catch(() => undefined);
        throw error;
      }
    }
    return this.get(userId, row.id);
  }

  async connectCatalog(userId: string, raw: unknown): Promise<McpConnectionDetail & { requiresOAuth: boolean }> {
    const input = connectCatalogSchema.parse(raw);
    const catalog = getCatalogEntry(input.catalogKey);
    if (!catalog || catalog.driver !== "generic") throw new McpError("mcp_protocol_unsupported", { status: 422 });
    const existing = await getConnectionByCatalogKey(userId, catalog.key);
    if (existing) {
      if (existing.deletedAt || existing.status === "revoked") {
        const endpoint = await validateRemoteUrl(catalog.endpointUrl);
        const credential =
          input.credential ??
          ({
            type: catalog.defaultAuthType,
            ...(catalog.defaultAuthType === "oauth2"
              ? { issuer: catalog.oauth?.issuer, scopes: catalog.oauth?.scopes ?? [] }
              : {}),
          } as CredentialInput);
        if (!catalog.authTypes.includes(credential.type)) throw new McpError("mcp_auth_required", { status: 422 });
        if (
          catalog.key === "dune" &&
          credential.type === "api_key_header" &&
          credential.headerName !== "x-dune-api-key"
        ) {
          throw new McpError("mcp_auth_required", { status: 422 });
        }
        const fields = await credentialFields({
          credential,
          userId,
          connectionId: existing.id,
          endpointOrigin: endpoint.origin,
        });
        const revived = await updateConnectionCas(existing, {
          ...fields,
          endpointUrl: endpoint.url.href,
          endpointUrlHash: endpoint.endpointUrlHash,
          endpointOrigin: endpoint.origin,
          endpointPathHash: endpoint.pathHash,
          catalogRevision: catalog.revision,
          deletedAt: null,
          revokedAt: null,
          enabled: false,
          status: credential.type === "oauth2" ? "pending" : "connected",
          discoveryFingerprint: null,
          connectedAt: credential.type === "oauth2" ? null : new Date(),
          credentialUpdatedAt: credential.type === "none" ? null : new Date(),
          lastTestedAt: null,
          lastHealthyAt: null,
          lastDiscoveredAt: null,
          lastDriftAt: null,
          lastErrorCode: null,
          serverName: null,
          serverVersion: null,
          protocolVersion: null,
          capabilityMetadata: null,
        });
        await resetConnectionTools(revived.id, revived.configurationRevision);
        if (credential.type !== "oauth2") await this.discover(userId, revived.id, true);
        return { ...(await this.get(userId, revived.id)), requiresOAuth: credential.type === "oauth2" };
      }
      const endpoint = await validateRemoteUrl(catalog.endpointUrl);
      if (input.credential) {
        if (!catalog.authTypes.includes(input.credential.type))
          throw new McpError("mcp_auth_required", { status: 422 });
        if (
          catalog.key === "dune" &&
          input.credential.type === "api_key_header" &&
          input.credential.headerName !== "x-dune-api-key"
        ) {
          throw new McpError("mcp_auth_required", { status: 422 });
        }
        const fields = await credentialFields({
          credential: input.credential,
          userId,
          connectionId: existing.id,
          endpointOrigin: endpoint.origin,
        });
        const replacement = await updateConnectionCasWithPrevious(existing, {
          ...fields,
          endpointUrl: endpoint.url.href,
          endpointUrlHash: endpoint.endpointUrlHash,
          endpointOrigin: endpoint.origin,
          endpointPathHash: endpoint.pathHash,
          catalogRevision: catalog.revision,
          enabled: false,
          status: input.credential.type === "oauth2" ? "pending" : "connected",
          discoveryFingerprint: null,
          connectedAt: input.credential.type === "oauth2" ? null : new Date(),
          lastTestedAt: null,
          lastHealthyAt: null,
          lastDiscoveredAt: null,
          lastDriftAt: null,
          lastErrorCode: null,
          credentialUpdatedAt: input.credential.type === "none" ? null : new Date(),
          serverName: null,
          serverVersion: null,
          protocolVersion: null,
          capabilityMetadata: null,
        });
        const replaced = replacement.updated;
        await bestEffortRevokeOAuth(replacement.previous);
        await resetConnectionTools(replaced.id, replaced.configurationRevision);
        if (input.credential.type !== "oauth2") await this.discover(userId, replaced.id, true);
        return { ...(await this.get(userId, replaced.id)), requiresOAuth: input.credential.type === "oauth2" };
      }
      const endpointChanged = existing.endpointUrlHash !== endpoint.endpointUrlHash;
      const catalogChanged = existing.catalogRevision !== catalog.revision;
      if (endpointChanged || catalogChanged) {
        const credentialMustReconnect =
          existing.authType !== "none" &&
          (endpoint.origin !== existing.endpointOrigin || (existing.authType === "oauth2" && endpointChanged));
        const reconciliation = await updateConnectionCasWithPrevious(existing, {
          endpointUrl: endpoint.url.href,
          endpointUrlHash: endpoint.endpointUrlHash,
          endpointOrigin: endpoint.origin,
          endpointPathHash: endpoint.pathHash,
          catalogRevision: catalog.revision,
          enabled: false,
          status: credentialMustReconnect ? "refresh_required" : "connected",
          discoveryFingerprint: null,
          lastTestedAt: null,
          lastHealthyAt: null,
          lastDiscoveredAt: null,
          lastDriftAt: null,
          lastErrorCode: credentialMustReconnect ? "mcp_auth_required" : null,
          serverName: null,
          serverVersion: null,
          protocolVersion: null,
          capabilityMetadata: null,
          ...(existing.authType === "none"
            ? {
                authFingerprint: credentialFingerprint({
                  connectionId: existing.id,
                  endpointOrigin: endpoint.origin,
                  authType: "none",
                }),
              }
            : {}),
          ...(credentialMustReconnect
            ? {
                encryptedCredentialEnvelope: null,
                credentialKid: null,
                authFingerprint: credentialFingerprint({
                  connectionId: existing.id,
                  endpointOrigin: endpoint.origin,
                  authType: existing.authType,
                }),
              }
            : {}),
        });
        const reconciled = reconciliation.updated;
        if (credentialMustReconnect) await bestEffortRevokeOAuth(reconciliation.previous);
        await resetConnectionTools(reconciled.id, reconciled.configurationRevision);
        if (!credentialMustReconnect) await this.discover(userId, reconciled.id, true);
        return {
          ...(await this.get(userId, reconciled.id)),
          requiresOAuth: credentialMustReconnect && existing.authType === "oauth2",
        };
      }
      return {
        ...(await this.get(userId, existing.id)),
        requiresOAuth: existing.authType === "oauth2" && existing.status !== "connected",
      };
    }
    await enforceSavedLimit(userId);
    const credential =
      input.credential ??
      ({
        type: catalog.defaultAuthType,
        ...(catalog.defaultAuthType === "oauth2"
          ? { issuer: catalog.oauth?.issuer, scopes: catalog.oauth?.scopes ?? [] }
          : {}),
      } as CredentialInput);
    if (!catalog.authTypes.includes(credential.type)) throw new McpError("mcp_auth_required", { status: 422 });
    if (catalog.key === "dune" && credential.type === "api_key_header" && credential.headerName !== "x-dune-api-key") {
      throw new McpError("mcp_auth_required", { status: 422 });
    }
    const endpoint = await validateRemoteUrl(catalog.endpointUrl);
    if (endpoint.url.href !== new URL(catalog.endpointUrl).href) throw new McpError("mcp_url_not_allowed");
    const id = randomUUID();
    const credentials = await credentialFields({
      credential,
      userId,
      connectionId: id,
      endpointOrigin: endpoint.origin,
    });
    const row = await insertConnection(
      {
        id,
        userId,
        source: "catalog",
        catalogKey: catalog.key,
        label: catalog.displayName,
        endpointUrl: endpoint.url.href,
        endpointUrlHash: endpoint.endpointUrlHash,
        endpointOrigin: endpoint.origin,
        endpointPathHash: endpoint.pathHash,
        transport: "streamable_http",
        catalogRevision: catalog.revision,
        enabled: false,
        status: credential.type === "oauth2" ? "pending" : "connected",
        ...credentials,
        credentialUpdatedAt: credential.type === "none" ? null : new Date(),
        connectedAt: credential.type === "oauth2" ? null : new Date(),
      },
      getEnv().MCP_MAX_SAVED_CONNECTIONS,
    );
    if (credential.type !== "oauth2") await this.discover(userId, row.id, true);
    return { ...(await this.get(userId, row.id)), requiresOAuth: credential.type === "oauth2" };
  }

  async test(userId: string, connectionId: string) {
    const row = await getConnection(userId, connectionId);
    const lease = await acquireMaintenanceLock(row.id);
    let session: McpRemoteSession | undefined;
    let phase: McpErrorPhase = "initialize";
    try {
      session = await McpRemoteSession.connect(row);
      phase = "tool_discovery";
      const identity = session.serverIdentity;
      // An initialization-only test must never produce an operationally ready
      // connection: when discovery has not completed (or the server identity
      // changed) the test performs discovery itself so `connected` retains its
      // strong invariant (credentials + initialize + discovery + health).
      if (!row.lastDiscoveredAt || session.identityChanged) {
        await this.performDiscovery(row, session, true);
        return { ok: true, server: identity };
      }
      const checkedAt = new Date();
      const needsReview = row.status === "needs_review" || hasUnresolvedToolReview(await listConnectionTools(row.id));
      await markConnectionState(row.id, row.configurationRevision, {
        status: needsReview ? "needs_review" : "connected",
        ...(needsReview ? { enabled: false } : {}),
        serverName: identity.name ?? null,
        serverVersion: identity.version ?? null,
        protocolVersion: identity.protocolVersion ?? null,
        capabilityMetadata: identity.capabilities,
        lastTestedAt: checkedAt,
        lastHealthyAt: checkedAt,
        lastErrorCode: needsReview ? "mcp_tool_changed" : null,
        lastErrorPhase: needsReview ? "tool_review" : null,
        lastErrorHttpStatus: null,
        lastErrorAt: needsReview ? checkedAt : null,
      });
      return { ok: true, server: identity };
    } catch (error) {
      const normalized = classifyMcpError(error, { phase });
      if (normalized.code !== "mcp_operation_in_progress") await this.persistFailure(row, normalized, phase);
      throw normalized;
    } finally {
      try {
        await session?.close().catch(() => process.emitWarning("MCP test session cleanup failed"));
      } finally {
        await lease.release();
      }
    }
  }

  async discover(userId: string, connectionId: string, force = false): Promise<McpConnectionDetail> {
    const row = await getConnection(userId, connectionId);
    // Catalog reconciliation may rediscover this connection itself. Run it
    // before taking the non-reentrant discovery lease.
    if (row.catalogKey && !isCurrentCatalogBinding(row)) {
      const reconciled = await this.connectCatalog(userId, { catalogKey: row.catalogKey });
      if (reconciled.requiresOAuth || reconciled.connection.connectionStatus === "refresh_required") {
        throw new McpError("mcp_auth_required", { status: 401 });
      }
      return reconciled;
    }
    const lease = await acquireMaintenanceLock(row.id);
    let session: McpRemoteSession | undefined;
    let phase: McpErrorPhase = "initialize";
    try {
      session = await McpRemoteSession.connect(row);
      phase = "tool_discovery";
      await this.performDiscovery(row, session, force);
      return this.get(userId, row.id);
    } catch (error) {
      const normalized = classifyMcpError(error, { phase });
      if (force && phase === "initialize") await invalidateDiscoveryCache(row.id);
      if (normalized.code !== "mcp_operation_in_progress") await this.persistFailure(row, normalized, phase);
      throw normalized;
    } finally {
      try {
        await session?.close().catch(() => process.emitWarning("MCP discovery session cleanup failed"));
      } finally {
        await lease.release();
      }
    }
  }

  private async performDiscovery(
    row: McpConnectionRow,
    session: McpRemoteSession,
    force: boolean,
  ): Promise<void> {
    const definitions = await session.discover(force);
    const catalog = row.catalogKey ? getCatalogEntry(row.catalogKey) : undefined;
    const identity = session.serverIdentity;
    const names = new Set<string>();
    const records = definitions.map((definition) => {
      const modelName = modelToolName(row.id, definition.name);
      if (names.has(modelName)) throw new McpError("mcp_tool_schema_invalid", { status: 422 });
      names.add(modelName);
      const decision = evaluateToolPolicy(definition, catalog);
      const fingerprint = fingerprintTool(definition, {
        ...(identity.name !== undefined ? { serverName: identity.name } : {}),
        ...(identity.version !== undefined ? { serverVersion: identity.version } : {}),
        serverInfo: identity.serverInfo,
        ...(identity.protocolVersion !== undefined ? { protocolVersion: identity.protocolVersion } : {}),
        serverCapabilities: identity.capabilities,
        endpointOrigin: row.endpointOrigin,
        endpointPathHash: row.endpointPathHash,
        policyRevision: decision.policyRevision,
      });
      return {
        definition,
        fingerprint,
        fingerprints: fingerprintToolManifest(definition),
        modelToolName: modelName,
        decision,
        sourceReviewed: Boolean(catalog),
      };
    });
    const fingerprint = fingerprintToolSet(
      records.map((record) => ({ name: record.definition.name, fingerprint: record.fingerprint })),
    );
    await replaceDiscoveredTools(row.id, records, {
      fingerprint,
      previousFingerprint: row.discoveryFingerprint,
      tested: true,
      configurationRevision: row.configurationRevision,
      authFingerprint: row.authFingerprint,
      endpointOrigin: row.endpointOrigin,
      endpointPathHash: row.endpointPathHash,
      catalogRevision: row.catalogRevision,
      serverName: identity.name ?? null,
      serverVersion: identity.version ?? null,
      protocolVersion: identity.protocolVersion ?? null,
      capabilityMetadata: identity.capabilities,
    });
  }

  private async persistFailure(row: McpConnectionRow, error: McpError, phase: McpErrorPhase): Promise<void> {
    const unresolvedReview = await listConnectionTools(row.id)
      .then(hasUnresolvedToolReview)
      .catch(() => row.status === "needs_review");
    const preserveReview = error.code !== "mcp_auth_required" && unresolvedReview;
    const failedAt = new Date();
    await markConnectionState(row.id, row.configurationRevision, {
      status:
        error.code === "mcp_tool_changed" || preserveReview
          ? "needs_review"
          : error.code === "mcp_auth_required"
            ? "refresh_required"
            : "unhealthy",
      ...(error.code === "mcp_tool_changed" || preserveReview
        ? { enabled: false, lastDriftAt: row.lastDriftAt ?? failedAt }
        : {}),
      lastTestedAt: failedAt,
      lastErrorCode: error.code,
      lastErrorPhase: error.phase ?? phase,
      lastErrorHttpStatus: error.httpStatus,
      lastErrorAt: failedAt,
    });
  }

  async update(userId: string, connectionId: string, raw: unknown) {
    const input = updateConnectionSchema.parse(raw);
    const configurationChanged = input.endpointUrl !== undefined || input.credential !== undefined;
    let row = await getConnection(userId, connectionId);
    if (input.enabled === true && (input.endpointUrl !== undefined || input.credential)) {
      throw new McpError("mcp_tool_not_approved", { status: 409 });
    }
    const patch: Partial<typeof row> = {};
    let credentialOrigin = row.endpointOrigin;
    if (input.displayName !== undefined) patch.label = input.displayName;
    if (input.endpointUrl !== undefined) {
      if (row.source !== "custom") throw new McpError("mcp_url_not_allowed", { status: 422 });
      const endpoint = await validateRemoteUrl(input.endpointUrl);
      if (endpoint.url.search) throw new McpError("mcp_url_not_allowed", { status: 422 });
      if (
        (await listConnections(userId)).some(
          (connection) => connection.id !== row.id && connection.endpointUrlHash === endpoint.endpointUrlHash,
        )
      ) {
        throw new McpError("mcp_duplicate_connection", { status: 409 });
      }
      if (
        !input.credential &&
        (row.authType === "oauth2" || (endpoint.origin !== row.endpointOrigin && row.authType !== "none"))
      ) {
        throw new McpError("mcp_auth_required", { status: 422 });
      }
      credentialOrigin = endpoint.origin;
      Object.assign(patch, {
        endpointUrl: endpoint.url.href,
        endpointUrlHash: endpoint.endpointUrlHash,
        endpointOrigin: endpoint.origin,
        endpointPathHash: endpoint.pathHash,
        discoveryFingerprint: null,
        status: input.credential?.type === "oauth2" ? "pending" : "connected",
        enabled: false,
        lastTestedAt: null,
        lastHealthyAt: null,
        lastDiscoveredAt: null,
        lastDriftAt: null,
        lastErrorCode: null,
        serverName: null,
        serverVersion: null,
        protocolVersion: null,
        capabilityMetadata: null,
      });
      if (!input.credential && row.authType === "none") {
        patch.authFingerprint = credentialFingerprint({
          connectionId: row.id,
          endpointOrigin: endpoint.origin,
          authType: "none",
        });
      }
    }
    if (input.credential) {
      if (row.catalogKey) {
        const catalog = getCatalogEntry(row.catalogKey);
        if (!catalog?.authTypes.includes(input.credential.type)) {
          throw new McpError("mcp_auth_required", { status: 422 });
        }
        if (
          row.catalogKey === "dune" &&
          input.credential.type === "api_key_header" &&
          input.credential.headerName !== "x-dune-api-key"
        ) {
          throw new McpError("mcp_auth_required", { status: 422 });
        }
      }
      const fields = await credentialFields({
        credential: input.credential,
        userId,
        connectionId: row.id,
        endpointOrigin: credentialOrigin,
      });
      Object.assign(patch, fields, {
        credentialUpdatedAt: input.credential.type === "none" ? null : new Date(),
        connectedAt: input.credential.type === "oauth2" ? null : new Date(),
        status: input.credential.type === "oauth2" ? "pending" : "connected",
        enabled: false,
        discoveryFingerprint: null,
        lastTestedAt: null,
        lastHealthyAt: null,
        lastDiscoveredAt: null,
        lastDriftAt: null,
        lastErrorCode: null,
        serverName: null,
        serverVersion: null,
        protocolVersion: null,
        capabilityMetadata: null,
      });
    }
    if (input.enabled !== undefined) {
      if (input.enabled) {
        const counts = await countConnections(userId);
        if (!row.enabled && counts.enabled >= getEnv().MCP_MAX_ENABLED_CONNECTIONS)
          throw new McpError("mcp_enabled_limit", { status: 409 });
        if (row.authType !== "none" && !row.encryptedCredentialEnvelope)
          throw new McpError("mcp_auth_required", { status: 409 });
        if (row.status === "refresh_required") throw new McpError("mcp_auth_required", { status: 409 });
        if (!row.lastHealthyAt) throw new McpError("mcp_server_unavailable", { status: 409 });
        if (!row.lastDiscoveredAt) throw new McpError("mcp_discovery_required", { status: 409 });
        if (row.status === "needs_review") throw new McpError("mcp_tool_changed", { status: 409 });
        if (row.status !== "connected") throw new McpError("mcp_auth_required", { status: 409 });
        const tools = await listConnectionTools(row.id);
        const approved = tools.filter(
          (tool) =>
            tool.enabled &&
            tool.permission === "allow_read" &&
            tool.risk === "read" &&
            tool.driftStatus === "approved" &&
            !tool.removedAt &&
            tool.approvedFingerprint === tool.discoveredFingerprint,
        );
        if (approved.length === 0) {
          const eligible = tools.filter(
            (tool) => tool.risk === "read" && !tool.removedAt && Boolean(tool.discoveredFingerprint),
          );
          if (eligible.length === 0) throw new McpError("mcp_no_eligible_tools", { status: 409 });
          throw new McpError("mcp_tool_not_approved", { status: 409 });
        }
      }
      patch.enabled = input.enabled;
    }
    let previousRow: McpConnectionRow | undefined;
    if (input.credential) {
      const replacement = await updateConnectionCasWithPrevious(
        row,
        patch,
        input.enabled === true ? getEnv().MCP_MAX_ENABLED_CONNECTIONS : undefined,
        configurationChanged,
      );
      row = replacement.updated;
      previousRow = replacement.previous;
    } else {
      row = await updateConnectionCas(
        row,
        patch,
        input.enabled === true ? getEnv().MCP_MAX_ENABLED_CONNECTIONS : undefined,
        configurationChanged,
      );
    }
    if (previousRow) await bestEffortRevokeOAuth(previousRow);
    if (input.endpointUrl !== undefined || input.credential) {
      await resetConnectionTools(row.id, row.configurationRevision);
    }
    if (
      (input.endpointUrl !== undefined || input.credential) &&
      input.credential?.type !== "oauth2" &&
      row.authType !== "oauth2"
    ) {
      await this.discover(userId, row.id, true);
    }
    return this.get(userId, row.id);
  }

  async updateTools(userId: string, connectionId: string, raw: unknown) {
    const input = updateConnectionToolsSchema.parse(raw);
    const row = await getConnection(userId, connectionId);
    if (row.source === "custom") {
      const requested = input.tools.filter((tool) => tool.permission === "allow_read").length;
      const existing = (await listConnectionTools(row.id)).filter(
        (tool) => tool.permission === "allow_read" && !input.tools.some((change) => change.name === tool.toolName),
      );
      if (requested + existing.length > getEnv().MCP_MAX_CUSTOM_APPROVED_TOOLS)
        throw new McpError("mcp_tool_limit", { status: 409 });
    }
    await approveConnectionTools(
      userId,
      row,
      input.tools,
      row.source === "custom" ? getEnv().MCP_MAX_CUSTOM_APPROVED_TOOLS : undefined,
    );
    await resolveConnectionReviewState(row);
    return this.get(userId, row.id);
  }

  async remove(userId: string, connectionId: string): Promise<void> {
    const row = await getConnection(userId, connectionId);
    const revoked = await softDeleteConnection(row);
    await bestEffortRevokeOAuth(revoked);
  }
}

export const mcpConnectionService = new McpConnectionService();
