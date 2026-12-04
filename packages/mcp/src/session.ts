import { getEnv } from "@robinhood-agent/config";
import { db, mcpConnection } from "@robinhood-agent/db";
import { and, eq } from "drizzle-orm";
import { isCurrentCatalogBinding } from "./catalog.js";
import { decryptCredentialEnvelope } from "./credential-envelope.js";
import { openDiscoveryCache } from "./discovery-cache.js";
import { McpError, classifyMcpError } from "./errors.js";
import type { McpConnectionRow } from "./repository.js";
import type { McpToolDefinition } from "./schemas.js";
import { freshOAuthEnvelope } from "./oauth-provider.js";
import { fingerprintServerIdentity, stableJson } from "./tool-fingerprint.js";
import { McpStreamableClient } from "./protocol-client.js";

export type McpServerSnapshot = {
  name?: string;
  version?: string;
  serverInfo: Record<string, unknown>;
  protocolVersion?: string;
  capabilities: Record<string, unknown>;
};

async function credentialHeaders(connection: McpConnectionRow): Promise<Record<string, string>> {
  if (connection.authType === "none") return {};
  if (!connection.encryptedCredentialEnvelope) throw new McpError("mcp_auth_required", { status: 401 });
  const encryptedEnvelope = connection.encryptedCredentialEnvelope;
  let decoded: Awaited<ReturnType<typeof decryptCredentialEnvelope>>;
  try {
    decoded = await decryptCredentialEnvelope(encryptedEnvelope, {
      userId: connection.userId,
      connectionId: connection.id,
      endpointOrigin: connection.endpointOrigin,
      authType: connection.authType,
      authFingerprint: connection.authFingerprint,
      credentialKid: connection.credentialKid,
    });
  } catch (error) {
    throw new McpError("mcp_auth_required", { status: 401, cause: error });
  }
  if (decoded.reencrypted) {
    await db
      .update(mcpConnection)
      .set({
        encryptedCredentialEnvelope: decoded.reencrypted.envelope,
        credentialKid: decoded.reencrypted.kid,
        updatedAt: new Date(),
      })
      .where(
        and(eq(mcpConnection.id, connection.id), eq(mcpConnection.encryptedCredentialEnvelope, encryptedEnvelope)),
      );
  }
  const payload = decoded.payload;
  if (payload.type !== "oauth2") {
    return payload.type === "bearer"
      ? { Authorization: `Bearer ${payload.token}` }
      : { [payload.headerName]: payload.token };
  }
  const fresh = await freshOAuthEnvelope(connection, payload);
  return { Authorization: `${fresh.tokenType ?? "Bearer"} ${fresh.accessToken}` };
}

export class McpRemoteSession {
  readonly connection: McpConnectionRow;
  readonly #client: McpStreamableClient;
  readonly #snapshot: McpServerSnapshot;
  readonly #abortSignal: AbortSignal | undefined;
  #discoveredRevision: number | undefined;
  #closing: Promise<void> | undefined;
  readonly #closeOnAbort = () => {
    void this.close().catch(() => process.emitWarning("MCP transport cleanup failed after cancellation"));
  };

  private constructor(
    connection: McpConnectionRow,
    client: McpStreamableClient,
    abortSignal?: AbortSignal,
  ) {
    this.connection = connection;
    this.#client = client;
    this.#snapshot = client.snapshot;
    this.#abortSignal = abortSignal;
    abortSignal?.addEventListener("abort", this.#closeOnAbort, { once: true });
  }

  static async connect(connection: McpConnectionRow, abortSignal?: AbortSignal): Promise<McpRemoteSession> {
    try {
      abortSignal?.throwIfAborted();
      if (connection.catalogKey && !isCurrentCatalogBinding(connection)) {
        throw new McpError("mcp_tool_changed", { status: 409 });
      }
      const headers = await credentialHeaders(connection);
      abortSignal?.throwIfAborted();
      const client = await McpStreamableClient.connect(connection, headers, abortSignal);
      if (abortSignal?.aborted) {
        await client.close().catch(() => process.emitWarning("MCP transport cleanup failed after cancellation"));
        abortSignal.throwIfAborted();
      }
      return new McpRemoteSession(connection, client, abortSignal);
    } catch (error) {
      throw classifyMcpError(error, { phase: "initialize" });
    }
  }

  get serverIdentity(): McpServerSnapshot {
    return this.#snapshot;
  }

  get identityChanged(): boolean {
    const identity = this.#snapshot;
    return (
      (this.connection.serverName !== null && this.connection.serverName !== (identity.name ?? null)) ||
      (this.connection.serverVersion !== null && this.connection.serverVersion !== (identity.version ?? null)) ||
      (this.connection.protocolVersion !== null &&
        this.connection.protocolVersion !== (identity.protocolVersion ?? null)) ||
      (this.connection.capabilityMetadata !== null &&
        stableJson(this.connection.capabilityMetadata) !== stableJson(identity.capabilities))
    );
  }

  async discover(force = false): Promise<McpToolDefinition[]> {
    const deadline = AbortSignal.timeout(getEnv().MCP_INITIALIZATION_TIMEOUT_MS);
    const signal = this.#abortSignal ? AbortSignal.any([this.#abortSignal, deadline]) : deadline;
    const cacheIdentity = {
      connectionId: this.connection.id,
      authFingerprint: this.connection.authFingerprint,
      catalogRevision: this.connection.catalogRevision,
      configurationRevision: this.connection.configurationRevision,
      endpointPathHash: this.connection.endpointPathHash,
      serverIdentityFingerprint: fingerprintServerIdentity(this.#snapshot),
    };
    let refresh = force || this.identityChanged;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        signal.throwIfAborted();
        if (this.#closing) throw new McpError("mcp_server_unavailable", { status: 409 });
        await this.#client.waitForDiscoveryInvalidation();
        const revision = this.#client.discoveryRevision;
        const cache = await openDiscoveryCache(
          cacheIdentity,
          refresh || (revision > 0 && revision !== this.#discoveredRevision),
        );
        refresh = false;
        if (revision !== this.#client.discoveryRevision) continue;
        const definitions = cache?.tools ?? await this.#client.listTools(signal);
        signal.throwIfAborted();
        if (revision !== this.#client.discoveryRevision) continue;
        if (cache && !cache.tools && !(await cache.store(definitions))) {
          if (revision !== this.#client.discoveryRevision) continue;
          break;
        }
        signal.throwIfAborted();
        if (this.#closing) throw new McpError("mcp_server_unavailable", { status: 409 });
        if (revision !== this.#client.discoveryRevision) continue;
        this.#discoveredRevision = revision;
        return definitions;
      }
      throw new McpError("mcp_operation_in_progress", { status: 409 });
    } catch (error) {
      throw classifyMcpError(error, { phase: "tool_discovery" });
    }
  }

  async callTool(definition: McpToolDefinition, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (this.#closing) throw new McpError("mcp_server_unavailable", { status: 409 });
    this.#assertDiscoveredRevision();
    const requestSignal = signal && this.#abortSignal && signal !== this.#abortSignal
      ? AbortSignal.any([signal, this.#abortSignal])
      : signal ?? this.#abortSignal;
    const result = await this.#client.callTool(definition, input, requestSignal);
    this.#assertDiscoveredRevision();
    return result;
  }

  #assertDiscoveredRevision(): void {
    if (this.#discoveredRevision !== this.#client.discoveryRevision) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
  }

  close(): Promise<void> {
    this.#abortSignal?.removeEventListener("abort", this.#closeOnAbort);
    return this.#closing ??= this.#client.close();
  }
}
