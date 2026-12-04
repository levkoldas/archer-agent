import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformation,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { CACHE_NAMESPACES, getEnv, MCP_LIMITS } from "@robinhood-agent/config";
import { activeTokenKeyId, decryptJsonEnvelopeWithMeta, encryptJsonEnvelope } from "@robinhood-agent/crypto";
import { db, schema, type Transaction } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { getCacheRedis } from "@robinhood-agent/queue";
import { McpError } from "@robinhood-agent/mcp";
import { DomainError } from "@robinhood-agent/shared";
import {
  createGuardedOAuthFetch,
  getCatalogEntry,
  invalidateDiscoveryCache,
  publicGuardedFetch,
  validateRemoteUrl,
} from "@robinhood-agent/mcp/internal";

const log = createLogger({ component: "robinhood-oauth" });

const oauthTokensSchema = z
  .object({
    access_token: z.string().min(1).max(65_536),
    token_type: z.string().regex(/^Bearer$/i),
    expires_in: z.number().int().positive().optional(),
    refresh_token: z.string().min(1).max(65_536).optional(),
    scope: z.string().max(4_096).optional(),
  })
  .passthrough();
const oauthClientInformationSchema = z
  .object({
    client_id: z.string().min(1).max(4_096),
    client_secret: z.string().max(16_384).optional(),
    client_id_issued_at: z.number().int().nonnegative().optional(),
    client_secret_expires_at: z.number().int().nonnegative().optional(),
  })
  .passthrough();
const oauthDiscoveryStateSchema = z.custom<OAuthDiscoveryState>(
  (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
);
const robinhoodOAuthEnvelopeSchema = z.strictObject({
  version: z.literal(2),
  authType: z.literal("oauth2"),
  userId: z.string().uuid(),
  connectionId: z.string().uuid(),
  endpointOrigin: z.url(),
  resource: z.url(),
  keyId: z.string().min(1).max(256),
  tokens: oauthTokensSchema.optional(),
  clientInformation: oauthClientInformationSchema.optional(),
  issuer: z.url().max(2_048).optional(),
  discoveryState: oauthDiscoveryStateSchema.optional(),
  updatedAt: z.iso.datetime(),
});
type RobinhoodOAuthEnvelope = z.infer<typeof robinhoodOAuthEnvelopeSchema>;

type RobinhoodEnvelopeBinding = {
  userId: string;
  connectionId: string;
  endpointOrigin: string | null;
};

type CredentialScope = Omit<RobinhoodEnvelopeBinding, "endpointOrigin"> & { configurationRevision: number };

function emptyEnvelope(binding: RobinhoodEnvelopeBinding): RobinhoodOAuthEnvelope {
  return robinhoodOAuthEnvelopeSchema.parse({
    version: 2,
    authType: "oauth2",
    userId: binding.userId,
    connectionId: binding.connectionId,
    endpointOrigin: binding.endpointOrigin,
    resource: new URL(getEnv().ROBINHOOD_MCP_URL).href,
    keyId: activeTokenKeyId(),
    updatedAt: new Date().toISOString(),
  });
}

async function decodeEnvelope(ciphertext: string, binding: RobinhoodEnvelopeBinding) {
  try {
    const outcome = await decryptJsonEnvelopeWithMeta<unknown>(ciphertext);
    const parsed = robinhoodOAuthEnvelopeSchema.parse(outcome.payload);
    if (
      parsed.userId !== binding.userId ||
      parsed.connectionId !== binding.connectionId ||
      parsed.endpointOrigin !== binding.endpointOrigin ||
      new URL(parsed.resource).origin !== binding.endpointOrigin ||
      parsed.keyId !== outcome.kid
    ) throw new Error("Robinhood credential envelope binding mismatch");
    return { envelope: parsed, rotate: outcome.reencryptWithActive };
  } catch (cause) {
    throw new McpError("mcp_auth_required", { status: 409, cause });
  }
}

function credentialScope(scope: CredentialScope) {
  const connection = schema.robinhoodConnection;
  return and(
    eq(connection.id, scope.connectionId),
    eq(connection.userId, scope.userId),
    eq(connection.configurationRevision, scope.configurationRevision),
    ne(connection.status, "revoked"),
  );
}

export async function getRobinhoodConnection(userId: string) {
  return (
    (
      await db.select().from(schema.robinhoodConnection).where(eq(schema.robinhoodConnection.userId, userId)).limit(1)
    )[0] ?? null
  );
}

export function robinhoodUnavailable(status?: (typeof schema.robinhoodConnection.$inferSelect)["status"]): DomainError {
  return status === "refresh_required"
    ? new DomainError("robinhood_authorization_expired", "Reconnect Robinhood in Connections to continue.", 409)
    : new DomainError("robinhood_disconnected", "Connect Robinhood in Connections to continue.", 409);
}

async function ensureRobinhoodConnection(userId: string) {
  const env = getEnv();
  const endpoint = await validateRemoteUrl(env.ROBINHOOD_MCP_URL);
  await db
    .insert(schema.robinhoodConnection)
    .values({
      userId,
      status: "pending",
      enabled: false,
      endpointOrigin: endpoint.origin,
      endpointPathHash: endpoint.pathHash,
      catalogRevision: getCatalogEntry("robinhood_trading")?.revision ?? "robinhood-trading-v1",
    })
    .onConflictDoNothing({ target: schema.robinhoodConnection.userId });
  const connection = await getRobinhoodConnection(userId);
  if (!connection) throw new Error("Unable to create Robinhood connection record");
  return connection;
}

async function loadEnvelope(scope: CredentialScope, client: typeof db | Transaction = db): Promise<RobinhoodOAuthEnvelope> {
  const [row] = await client.select({
    endpointOrigin: schema.robinhoodConnection.endpointOrigin,
    encryptedTokenEnvelope: schema.robinhoodConnection.encryptedTokenEnvelope,
  }).from(schema.robinhoodConnection).where(credentialScope(scope)).limit(1);
  if (!row) throw new McpError("mcp_auth_required", { status: 409 });
  const binding = { ...scope, endpointOrigin: row.endpointOrigin };
  if (!row.encryptedTokenEnvelope) return emptyEnvelope(binding);
  const { envelope, rotate } = await decodeEnvelope(row.encryptedTokenEnvelope, binding);
  // In a credential write transaction the caller will encrypt once with the active key.
  if (client === db && rotate) {
    const keyId = activeTokenKeyId();
    const [rotated] = await db.update(schema.robinhoodConnection)
      .set({ encryptedTokenEnvelope: await encryptJsonEnvelope({ ...envelope, keyId }), tokenKid: keyId, updatedAt: new Date() })
      .where(and(credentialScope(scope), eq(schema.robinhoodConnection.encryptedTokenEnvelope, row.encryptedTokenEnvelope)))
      .returning({ id: schema.robinhoodConnection.id });
    if (!rotated) throw new McpError("mcp_auth_required", { status: 409 });
    envelope.keyId = keyId;
  }
  return envelope;
}

async function bestEffortRevokeRobinhoodEnvelope(envelope: RobinhoodOAuthEnvelope): Promise<void> {
  try {
    if (!envelope.tokens) return;
    const metadata = envelope.discoveryState?.authorizationServerMetadata as Record<string, unknown> | undefined;
    const endpointValue = metadata?.["revocation_endpoint"];
    if (typeof endpointValue !== "string") return;
    const endpoint = await validateRemoteUrl(endpointValue);
    const issuer = envelope.issuer ?? envelope.discoveryState?.authorizationServerUrl;
    if (!issuer || endpoint.origin !== new URL(issuer).origin) return;
    const token = envelope.tokens.refresh_token ?? envelope.tokens.access_token;
    if (!token) return;
    const client = envelope.clientInformation as (OAuthClientInformation & { client_secret?: string }) | undefined;
    const body = new URLSearchParams({
      token,
      token_type_hint: envelope.tokens.refresh_token ? "refresh_token" : "access_token",
      ...(client?.client_id ? { client_id: client.client_id } : {}),
      ...(client?.client_secret ? { client_secret: client.client_secret } : {}),
    });
    const response = await createGuardedOAuthFetch({
      allowedOrigins: [endpoint.origin],
      timeoutMs: getEnv().MCP_INITIALIZATION_TIMEOUT_MS,
      maxResponseBytes: MCP_LIMITS.oauthRevocationResponseBytes,
    })(endpoint.url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    await response.body?.cancel().catch(() => undefined);
  } catch {
    // Local credential invalidation remains authoritative when upstream
    // revocation is unsupported or unavailable.
  }
}

export class RobinhoodOAuthProvider implements OAuthClientProvider {
  readonly redirectUrl: string;
  readonly clientMetadata: OAuthClientMetadata;
  authorizationUrl?: URL;
  private readonly prefix: string;
  private readonly ttl: number;

  constructor(
    readonly userId: string,
    readonly connectionId: string,
    readonly configurationRevision: number,
  ) {
    const env = getEnv();
    const callback = env.ROBINHOOD_OAUTH_CALLBACK_URL ?? new URL("/api/robinhood/callback", env.APP_ORIGIN).toString();
    const parsedCallback = new URL(callback);
    if (
      parsedCallback.origin !== new URL(env.APP_ORIGIN).origin ||
      parsedCallback.search ||
      parsedCallback.hash ||
      (env.NODE_ENV === "production" && parsedCallback.protocol !== "https:")
    ) {
      throw new Error("Robinhood OAuth callback URL is not allowed");
    }
    this.redirectUrl = callback;
    this.clientMetadata = {
      client_name: env.APP_NAME,
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
    this.prefix = `${CACHE_NAMESPACES.oauth}robinhood:${connectionId}:${configurationRevision}`;
    this.ttl = env.ROBINHOOD_OAUTH_FLOW_TTL_SECONDS;
  }

  private key(name: string): string {
    return `${this.prefix}:${name}`;
  }

  async state(): Promise<string> {
    const candidate = randomBytes(32).toString("base64url");
    return await getCacheRedis().set(this.key("state"), candidate, "EX", this.ttl, "NX", "GET") ?? candidate;
  }

  private async updateEnvelope(apply: (envelope: RobinhoodOAuthEnvelope) => void): Promise<void> {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${this.connectionId}, 0))`);
      const envelope = await loadEnvelope(this, tx);
      apply(envelope);
      const now = new Date();
      const keyId = activeTokenKeyId();
      const [saved] = await tx.update(schema.robinhoodConnection).set({
        encryptedTokenEnvelope: await encryptJsonEnvelope({ ...envelope, keyId, updatedAt: now.toISOString() }),
        tokenKid: keyId,
        ...(!envelope.tokens ? { tokenExpiresAt: null } : {}),
        updatedAt: now,
      }).where(credentialScope(this)).returning({ id: schema.robinhoodConnection.id });
      if (!saved) throw new McpError("mcp_auth_required", { status: 409 });
    });
  }

  async assertAndConsumeState(received: string): Promise<void> {
    const redis = getCacheRedis();
    const expected = await redis.get(this.key("state"));
    if (expected === null) throw new Error("Robinhood OAuth state is missing or expired");
    const a = Buffer.from(expected);
    const b = Buffer.from(received);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("Robinhood OAuth state mismatch");
    if (await redis.call("DELEX", this.key("state"), "IFEQ", expected) !== 1) {
      throw new Error("Robinhood OAuth state is missing or expired");
    }
  }

  async clientInformation(): Promise<OAuthClientInformation | undefined> {
    return (await loadEnvelope(this)).clientInformation;
  }

  async saveClientInformation(value: OAuthClientInformation): Promise<void> {
    const parsed = oauthClientInformationSchema.parse(value);
    await this.updateEnvelope(envelope => { envelope.clientInformation = parsed; });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return (await loadEnvelope(this)).tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    let issuedEnvelope: RobinhoodOAuthEnvelope | undefined;
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${this.connectionId}, 0))`);
        const [current] = await tx
          .select()
          .from(schema.robinhoodConnection)
          .where(credentialScope(this))
          .limit(1)
          .for("update");
        if (!current) throw new McpError("mcp_auth_required", { status: 409 });
        const binding = {
          userId: current.userId,
          connectionId: current.id,
          endpointOrigin: current.endpointOrigin,
        };
        const envelope = current.encryptedTokenEnvelope
          ? (await decodeEnvelope(current.encryptedTokenEnvelope, binding)).envelope
          : emptyEnvelope(binding);
        const activeKid = activeTokenKeyId();
        envelope.tokens = oauthTokensSchema.parse(tokens);
        envelope.updatedAt = new Date().toISOString();
        envelope.keyId = activeKid;
        issuedEnvelope = envelope;
        const expiresIn = typeof tokens.expires_in === "number" ? tokens.expires_in : undefined;
        const preserveReview = current.status === "needs_review";
        // A token write during the initial flow (status pending) moves the
        // connection to `verifying`; a mid-session refresh preserves the
        // existing status because token refresh is not a connection result.
        const nextStatus =
          current.status === "pending" ? "verifying" : preserveReview ? "needs_review" : current.status;
        const [saved] = await tx
          .update(schema.robinhoodConnection)
          .set({
            encryptedTokenEnvelope: await encryptJsonEnvelope(envelope),
            tokenKid: activeKid,
            status: nextStatus,
            tokenExpiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
            lastRefreshedAt: new Date(),
            lastErrorCode: preserveReview ? current.lastErrorCode : null,
            lastErrorPhase: preserveReview ? current.lastErrorPhase : null,
            lastErrorHttpStatus: preserveReview ? current.lastErrorHttpStatus : null,
            lastErrorAt: preserveReview ? current.lastErrorAt : null,
            updatedAt: new Date(),
          })
          .where(credentialScope(this))
          .returning({ id: schema.robinhoodConnection.id });
        if (!saved) throw new Error("Robinhood connection changed while tokens were being saved");
      });
    } catch (error) {
      if (issuedEnvelope) await bestEffortRevokeRobinhoodEnvelope(issuedEnvelope);
      throw error;
    }
  }

  async saveDiscoveryState(discoveryState: OAuthDiscoveryState): Promise<void> {
    await validateRemoteUrl(discoveryState.authorizationServerUrl);
    const metadataIssuer = discoveryState.authorizationServerMetadata?.issuer;
    if (metadataIssuer && metadataIssuer !== discoveryState.authorizationServerUrl) {
      throw new Error("Robinhood OAuth issuer metadata mismatch");
    }
    const resource = await this.validateResourceURL(
      getEnv().ROBINHOOD_MCP_URL,
      discoveryState.resourceMetadata?.resource,
    );
    const parsed = oauthDiscoveryStateSchema.parse(discoveryState);
    await this.updateEnvelope(envelope => {
      envelope.discoveryState = parsed;
      envelope.issuer = metadataIssuer ?? discoveryState.authorizationServerUrl;
      envelope.resource = resource?.href ?? new URL(getEnv().ROBINHOOD_MCP_URL).href;
    });
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return (await loadEnvelope(this)).discoveryState;
  }

  validateResourceURL(serverUrl: string | URL, resource?: string): Promise<URL | undefined> {
    const expected = new URL(getEnv().ROBINHOOD_MCP_URL);
    const actualServer = new URL(serverUrl);
    if (actualServer.href !== expected.href) throw new Error("Robinhood OAuth server resource mismatch");
    if (!resource) return Promise.resolve(expected);
    const actualResource = new URL(resource);
    const resourcePath = actualResource.pathname.endsWith("/")
      ? actualResource.pathname
      : `${actualResource.pathname}/`;
    const endpointPath = expected.pathname.endsWith("/") ? expected.pathname : `${expected.pathname}/`;
    if (
      actualResource.origin !== expected.origin ||
      actualResource.username ||
      actualResource.password ||
      actualResource.hash ||
      (actualResource.search && actualResource.search !== expected.search) ||
      !endpointPath.startsWith(resourcePath)
    ) {
      throw new Error("Robinhood OAuth resource audience mismatch");
    }
    return Promise.resolve(actualResource);
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    const validated = await validateRemoteUrl(url);
    const issuer = (await loadEnvelope(this)).issuer;
    if (!issuer || validated.origin !== new URL(issuer).origin) {
      throw new Error("Robinhood OAuth authorization endpoint origin mismatch");
    }
    this.authorizationUrl = url;
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await getCacheRedis().set(this.key("verifier"), codeVerifier, "EX", this.ttl);
  }

  async codeVerifier(): Promise<string> {
    const value = await getCacheRedis().get(this.key("verifier"));
    if (!value) throw new Error("Robinhood OAuth PKCE verifier is missing or expired");
    return value;
  }

  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier"): Promise<void> {
    if (scope === "verifier" || scope === "all") await getCacheRedis().del(this.key("verifier"));
    if (scope !== "verifier") {
      await this.updateEnvelope(envelope => {
        if (scope === "tokens" || scope === "all") delete envelope.tokens;
        if (scope === "client" || scope === "all") delete envelope.clientInformation;
      });
    }
  }
}

export async function startRobinhoodOAuth(
  userId: string,
  options: { force?: boolean } = {},
): Promise<{ status: "connected" } | { status: "authorization_required"; authorizationUrl: string }> {
  const connection = await ensureRobinhoodConnection(userId);
  const authoritativeEndpoint = await validateRemoteUrl(getEnv().ROBINHOOD_MCP_URL);
  const catalogRevision = getCatalogEntry("robinhood_trading")?.revision ?? "robinhood-trading-v1";
  if (!options.force && connection.status === "connected" && connection.enabled && connection.encryptedTokenEnvelope &&
      connection.endpointOrigin === authoritativeEndpoint.origin && connection.endpointPathHash === authoritativeEndpoint.pathHash) {
    try {
      const envelope = await loadEnvelope({ userId, connectionId: connection.id, configurationRevision: connection.configurationRevision });
      if (envelope.tokens) return { status: "connected" };
    } catch (error) {
      if (!(error instanceof McpError) || error.code !== "mcp_auth_required") throw error;
      // An unreadable credential must be replaced by explicit authorization.
    }
  }
  const pending = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [current] = await tx
      .select({
        configurationRevision: schema.robinhoodConnection.configurationRevision,
        endpointOrigin: schema.robinhoodConnection.endpointOrigin,
        encryptedTokenEnvelope: schema.robinhoodConnection.encryptedTokenEnvelope,
      })
      .from(schema.robinhoodConnection)
      .where(eq(schema.robinhoodConnection.id, connection.id))
      .limit(1)
      .for("update");
    if (!current || current.configurationRevision !== connection.configurationRevision) return null;
    const [saved] = await tx
      .update(schema.robinhoodConnection)
      .set({
        status: "pending",
        enabled: false,
        encryptedTokenEnvelope: null,
        tokenKid: null,
        tokenExpiresAt: null,
        authFingerprint: null,
        endpointOrigin: authoritativeEndpoint.origin,
        endpointPathHash: authoritativeEndpoint.pathHash,
        catalogRevision,
        configurationRevision: current.configurationRevision + 1,
        discoveryFingerprint: null,
        lastTestedAt: null,
        lastDiscoveredAt: null,
        lastHealthyAt: null,
        lastDriftAt: null,
        lastErrorCode: null,
        lastErrorPhase: null,
        lastErrorHttpStatus: null,
        lastErrorAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.robinhoodConnection.id, connection.id),
          eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
        ),
      )
      .returning({ id: schema.robinhoodConnection.id });
    if (!saved) return null;
    await tx
      .update(schema.mcpToolDiscovery)
      .set({
        exposeToAgent: false,
        approvedFingerprint: null,
        driftStatus: "unreviewed",
        approvedAt: null,
        approvedBy: null,
        removedAt: null,
      })
      .where(
        and(
          eq(schema.mcpToolDiscovery.connectionId, connection.id),
          eq(schema.mcpToolDiscovery.classification, "read"),
        ),
      );
    return {
      configurationRevision: current.configurationRevision + 1,
      previousEndpointOrigin: current.endpointOrigin,
      encryptedTokenEnvelope: current.encryptedTokenEnvelope,
    };
  });
  if (!pending) throw new Error("Robinhood connection changed while OAuth was starting");
  await invalidateDiscoveryCache(connection.id);
  const pendingRevision = pending.configurationRevision;
  const provider = new RobinhoodOAuthProvider(userId, connection.id, pendingRevision);
  if (pending.encryptedTokenEnvelope) {
    try {
      const { envelope } = await decodeEnvelope(pending.encryptedTokenEnvelope, {
        userId,
        connectionId: connection.id,
        endpointOrigin: pending.previousEndpointOrigin,
      });
      await bestEffortRevokeRobinhoodEnvelope(envelope);
    } catch {
      // Local invalidation is already complete and reconnect must remain
      // possible even when an obsolete envelope can no longer be decrypted.
    }
  }
  try {
    await auth(provider, { serverUrl: getEnv().ROBINHOOD_MCP_URL, fetchFn: publicGuardedFetch });
  } catch (error) {
    await db
      .update(schema.robinhoodConnection)
      .set({ status: "error", lastErrorCode: "oauth_discovery_failed", updatedAt: new Date() })
      .where(
        and(
          eq(schema.robinhoodConnection.id, connection.id),
          eq(schema.robinhoodConnection.configurationRevision, pendingRevision),
        ),
      );
    throw error;
  }
  if (!provider.authorizationUrl) {
    await db
      .update(schema.robinhoodConnection)
      .set({ status: "error", lastErrorCode: "oauth_authorization_url_missing", updatedAt: new Date() })
      .where(
        and(
          eq(schema.robinhoodConnection.id, connection.id),
          eq(schema.robinhoodConnection.configurationRevision, pendingRevision),
        ),
      );
    throw new Error("Robinhood OAuth did not return an authorization URL");
  }
  return { status: "authorization_required", authorizationUrl: provider.authorizationUrl.toString() };
}

type RobinhoodOAuthCompletion =
  | { result: "connected"; source: "robinhood" }
  | {
      result: "connection_error";
      code: string;
      phase: string | null;
      httpStatus: number | null;
      source: "robinhood";
    }
  | { result: "refresh_required"; code: string; source: "robinhood" };

/**
 * Complete the OAuth authorization-code exchange, persist the tokens, and then
 * run MCP verification + tool discovery as a distinct phase.
 *
 * A token exchange is an authentication success, never a connection success:
 * `connected` is only reported after initialize and discovery both succeeded.
 * When MCP verification fails after credentials were safely stored, the
 * credentials remain usable and the failure is reported as a connection error
 * (not an OAuth failure).
 */
export async function finishRobinhoodOAuth(
  userId: string,
  input: { code: string; state: string; iss: string },
): Promise<RobinhoodOAuthCompletion> {
  const connection = await getRobinhoodConnection(userId);
  if (!connection || connection.status !== "pending") throw new McpError("mcp_auth_required", { status: 409 });
  const provider = new RobinhoodOAuthProvider(userId, connection.id, connection.configurationRevision);
  await provider.assertAndConsumeState(input.state);
  const expectedIssuer = (await loadEnvelope(provider)).issuer;
  if (!expectedIssuer || input.iss !== expectedIssuer) {
    throw new Error("Robinhood OAuth issuer mismatch");
  }
  await auth(provider, {
    serverUrl: getEnv().ROBINHOOD_MCP_URL,
    authorizationCode: input.code,
    fetchFn: publicGuardedFetch,
  });
  const verified = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [saved] = await tx
      .update(schema.robinhoodConnection)
      .set({
        status: "verifying",
        enabled: false,
        authFingerprint: randomBytes(32).toString("hex"),
        configurationRevision: connection.configurationRevision + 1,
        discoveryFingerprint: null,
        connectedAt: connection.connectedAt ?? new Date(),
        lastRefreshedAt: new Date(),
        lastTestedAt: null,
        lastDiscoveredAt: null,
        lastHealthyAt: null,
        lastDriftAt: null,
        revokedAt: null,
        lastErrorCode: null,
        lastErrorPhase: null,
        lastErrorHttpStatus: null,
        lastErrorAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.robinhoodConnection.id, connection.id),
          eq(schema.robinhoodConnection.configurationRevision, connection.configurationRevision),
        ),
      )
      .returning({ id: schema.robinhoodConnection.id });
    if (!saved) return false;
    await tx
      .update(schema.mcpToolDiscovery)
      .set({
        exposeToAgent: false,
        approvedFingerprint: null,
        driftStatus: "unreviewed",
        approvedAt: null,
        approvedBy: null,
        removedAt: null,
      })
      .where(
        and(
          eq(schema.mcpToolDiscovery.connectionId, connection.id),
          eq(schema.mcpToolDiscovery.classification, "read"),
        ),
      );
    return true;
  });
  if (!verified) throw new Error("Robinhood connection changed while OAuth was completing");
  await invalidateDiscoveryCache(connection.id);
  const { verifyRobinhoodMcpConnection } = await import("./mcp-client.js");
  try {
    await verifyRobinhoodMcpConnection(userId, { reason: "oauth" });
    return { result: "connected", source: "robinhood" };
  } catch (error) {
    const { classifyMcpError } = await import("@robinhood-agent/mcp");
    const normalized = classifyMcpError(error, { phase: "initialize" });
    if (normalized.code === "mcp_auth_required" || normalized.code === "mcp_oauth_failed") {
      return { result: "refresh_required", code: normalized.code, source: "robinhood" };
    }
    return {
      result: "connection_error",
      code: normalized.code,
      phase: normalized.phase,
      httpStatus: normalized.httpStatus,
      source: "robinhood",
    };
  }
}

export async function disconnectRobinhood<T>(
  userId: string,
  revokeLocalDependents: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const connection = await getRobinhoodConnection(userId);
  const { result, encryptedEnvelope } = await db.transaction(async (tx) => {
    const result = await revokeLocalDependents(tx);
    if (!connection) return { result, encryptedEnvelope: null };
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [current] = await tx
      .select({
        configurationRevision: schema.robinhoodConnection.configurationRevision,
        endpointOrigin: schema.robinhoodConnection.endpointOrigin,
        encryptedTokenEnvelope: schema.robinhoodConnection.encryptedTokenEnvelope,
      })
      .from(schema.robinhoodConnection)
      .where(eq(schema.robinhoodConnection.id, connection.id))
      .limit(1)
      .for("update");
    if (!current) return { result, encryptedEnvelope: null };
    await tx
      .update(schema.robinhoodConnection)
      .set({
        status: "revoked",
        enabled: false,
        encryptedTokenEnvelope: null,
        tokenKid: null,
        tokenExpiresAt: null,
        authFingerprint: null,
        configurationRevision: current.configurationRevision + 1,
        discoveryFingerprint: null,
        lastTestedAt: null,
        lastDiscoveredAt: null,
        lastHealthyAt: null,
        lastDriftAt: null,
        lastErrorCode: null,
        lastErrorPhase: null,
        lastErrorHttpStatus: null,
        lastErrorAt: null,
        revokedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(schema.robinhoodConnection.id, connection.id));
    await tx
      .update(schema.mcpToolDiscovery)
      .set({
        exposeToAgent: false,
        approvedFingerprint: null,
        driftStatus: "unreviewed",
        approvedAt: null,
        approvedBy: null,
      })
      .where(eq(schema.mcpToolDiscovery.connectionId, connection.id));
    return { result, encryptedEnvelope: current };
  });
  if (!connection) return result;
  if (encryptedEnvelope?.encryptedTokenEnvelope) {
    try {
      const { envelope } = await decodeEnvelope(encryptedEnvelope.encryptedTokenEnvelope, {
        userId,
        connectionId: connection.id,
        endpointOrigin: encryptedEnvelope.endpointOrigin,
      });
      await bestEffortRevokeRobinhoodEnvelope(envelope);
    } catch {
      // Local revocation already succeeded; stale or unreadable upstream
      // credentials must not make disconnect fail.
    }
  }
  await invalidateDiscoveryCache(connection.id);
  log.info(
    { userIdHash: createHash("sha256").update(userId).digest("hex").slice(0, 20) },
    "robinhood connection revoked",
  );
  return result;
}

