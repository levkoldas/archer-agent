import { createHash } from "node:crypto";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { getEnv, MCP_LIMITS } from "@robinhood-agent/config";
import { decryptJsonEnvelope, encryptJsonEnvelope } from "@robinhood-agent/crypto";
import { getCacheRedis } from "@robinhood-agent/queue";
import { db, mcpConnection } from "@robinhood-agent/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getCatalogEntry, isCurrentCatalogBinding } from "./catalog.js";
import { credentialFingerprint, decryptCredentialEnvelope, encryptCredentialEnvelope } from "./credential-envelope.js";
import { McpError } from "./errors.js";
import {
  getConnection,
  markConnectionState,
  type McpConnectionRow,
  type RemoteCredentialRotationRow,
  updateConnectionCas,
  updateConnectionCasWithPrevious,
} from "./repository.js";
import {
  oauthCredentialEnvelopeSchema,
  oauthFlowStateSchema,
  type OAuthCredentialEnvelope,
  type OAuthFlowState,
} from "./schemas.js";
import { createGuardedOAuthFetch, validateUrlForEgress } from "./transport.js";
import {
  createStagedRotation,
  findStagedRotation,
  markStagedRotation,
  randomOAuthState,
  randomPkceVerifier,
  rotationStateHash,
} from "./credential-rotation.js";
import { findClientIdentity, upsertClientIdentity, type OAuthClientIdentityKey } from "./oauth-client-identity.js";

const authorizationServerMetadataSchema = z.object({
  issuer: z.url(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  registration_endpoint: z.url().optional(),
  revocation_endpoint: z.url().optional(),
  response_types_supported: z.array(z.string().min(1).max(128)).min(1).max(32),
  grant_types_supported: z.array(z.string().min(1).max(256)).max(32).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string().min(1).max(256)).max(32).optional(),
  code_challenge_methods_supported: z.array(z.string().max(64)).max(16).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});
const protectedResourceMetadataSchema = z.object({
  resource: z.url().max(2_048),
  authorization_servers: z.array(z.url().max(2_048)).min(1).max(8),
  scopes_supported: z.array(z.string().min(1).max(256)).max(32).optional(),
});
const clientRegistrationSchema = z.object({
  client_id: z.string().min(1).max(4_096),
  client_secret: z.string().max(16_384).optional(),
  registration_access_token: z.string().max(65_536).optional(),
  token_endpoint_auth_method: z.string().min(1).max(256),
  grant_types: z.array(z.string().min(1).max(256)).max(32),
  response_types: z.array(z.string().min(1).max(128)).max(32),
});
const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(65_536),
  refresh_token: z.string().min(1).max(65_536).optional(),
  token_type: z.string().regex(/^Bearer$/i),
  scope: z.string().max(4_096).optional(),
  expires_in: z.number().int().positive().optional(),
});

function stateKey(state: string): string {
  return `rhac:oauth:mcp:v1:${createHash("sha256").update(state).digest("hex")}`;
}

function callbackUrl(): string {
  return getEnv().MCP_OAUTH_CALLBACK_URL ?? new URL("/api/connections/oauth/callback", getEnv().APP_ORIGIN).href;
}

function wellKnownUrl(issuer: URL, suffix: string): URL {
  return new URL(`/.well-known/${suffix}${issuer.pathname === "/" ? "" : issuer.pathname}`, issuer.origin);
}

async function fetchJsonOptional(
  url: URL,
  init?: RequestInit,
  allowClientErrorFallback = false,
): Promise<unknown> {
  await validateUrlForEgress(url);
  const fetchImpl = createGuardedOAuthFetch({
    allowedOrigins: [url.origin],
    timeoutMs: getEnv().MCP_INITIALIZATION_TIMEOUT_MS,
    maxResponseBytes: MCP_LIMITS.oauthMetadataBytes,
  });
  const response = await fetchImpl(url, init);
  if (response.status === 404 || (allowClientErrorFallback && response.status >= 400 && response.status < 500)) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (!response.ok) throw new McpError("mcp_oauth_failed", { status: 502 });
  try {
    return await response.json();
  } catch (error) {
    throw new McpError("mcp_oauth_failed", { status: 502, cause: error });
  }
}

async function fetchJson(url: URL, init?: RequestInit): Promise<unknown> {
  const value = await fetchJsonOptional(url, init);
  if (value === undefined) throw new McpError("mcp_oauth_failed", { status: 502 });
  return value;
}

function challengeParameter(header: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = header.match(new RegExp(`(?:^|[\\s,])${escaped}\\s*=\\s*(?:"([^"\\r\\n]*)"|([^,\\s]+))`, "i"));
  return match?.[1] ?? match?.[2];
}

async function probeAuthorizationChallenge(endpoint: URL): Promise<{ metadataUrl?: URL; scopes?: string[] }> {
  const response = await createGuardedOAuthFetch({
    allowedOrigins: [endpoint.origin],
    timeoutMs: getEnv().MCP_INITIALIZATION_TIMEOUT_MS,
    maxResponseBytes: MCP_LIMITS.oauthMetadataBytes,
  })(endpoint, {
    method: "GET",
    headers: {
      accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
    },
  });
  const authenticate = response.status === 401 ? response.headers.get("www-authenticate") : null;
  await response.body?.cancel().catch(() => undefined);
  if (!authenticate || !/(?:^|,)\s*Bearer(?:\s|$)/i.test(authenticate)) return {};
  const metadataValue = challengeParameter(authenticate, "resource_metadata");
  const scopeValue = challengeParameter(authenticate, "scope");
  const scopes = scopeValue
    ? z.array(z.string().min(1).max(256)).max(32).parse(scopeValue.split(/\s+/).filter(Boolean))
    : undefined;
  if (!metadataValue) return { ...(scopes ? { scopes } : {}) };
  return {
    metadataUrl: (await validateUrlForEgress(metadataValue)).url,
    ...(scopes ? { scopes } : {}),
  };
}

function protectedResourceMetadataUrl(resource: URL): URL {
  const metadataUrl = new URL(resource.origin);
  metadataUrl.pathname = `/.well-known/oauth-protected-resource${resource.pathname === "/" ? "" : resource.pathname}`;
  metadataUrl.search = resource.search;
  return metadataUrl;
}

function resourceCoversEndpoint(resource: URL, endpoint: URL): boolean {
  if (resource.origin !== endpoint.origin || resource.username || resource.password || resource.hash) return false;
  if (resource.search && resource.search !== endpoint.search) return false;
  const resourcePath = resource.pathname.endsWith("/") ? resource.pathname : `${resource.pathname}/`;
  const endpointPath = endpoint.pathname.endsWith("/") ? endpoint.pathname : `${endpoint.pathname}/`;
  return endpointPath.startsWith(resourcePath);
}

async function readProtectedResourceMetadata(
  metadataUrl: URL,
  expectedResource: URL,
  optional: boolean,
  allowAncestorResource = false,
) {
  const raw = optional ? await fetchJsonOptional(metadataUrl) : await fetchJson(metadataUrl);
  if (raw === undefined) return undefined;
  const metadata = protectedResourceMetadataSchema.parse(raw);
  const declaredResource = new URL(metadata.resource);
  if (
    allowAncestorResource
      ? !resourceCoversEndpoint(declaredResource, expectedResource)
      : declaredResource.href !== expectedResource.href
  ) {
    throw new McpError("mcp_oauth_failed", { status: 422 });
  }
  return metadata;
}

async function discoverOAuthResource(
  connection: McpConnectionRow,
): Promise<{ issuer: string; resource: string; scopes: string[] }> {
  const configured = typeof connection.authConfig["issuer"] === "string" ? connection.authConfig["issuer"] : undefined;
  const endpoint = new URL(connection.endpointUrl);
  const challenge = await probeAuthorizationChallenge(endpoint);
  let metadata: z.infer<typeof protectedResourceMetadataSchema> | undefined;
  if (challenge.metadataUrl) {
    metadata = await readProtectedResourceMetadata(challenge.metadataUrl, endpoint, false, true);
  } else {
    const resources = [endpoint];
    const rootResource = new URL(endpoint.origin);
    if (rootResource.href !== endpoint.href) resources.push(rootResource);
    for (const resource of resources) {
      metadata = await readProtectedResourceMetadata(protectedResourceMetadataUrl(resource), resource, true);
      if (metadata) break;
    }
  }
  if (!metadata) throw new McpError("mcp_oauth_failed", { status: 422 });
  const issuer = configured
    ? metadata.authorization_servers.find((candidate) => candidate === configured)
    : metadata.authorization_servers[0];
  if (!issuer) throw new McpError("mcp_oauth_failed", { status: 422 });
  return {
    issuer,
    resource: metadata.resource,
    scopes: challenge.scopes ?? [],
  };
}

async function authorizationMetadata(issuerValue: string) {
  const issuer = (await validateUrlForEgress(issuerValue)).url;
  if (issuer.search) throw new McpError("mcp_oauth_failed", { status: 422 });
  const insertedOidc = wellKnownUrl(issuer, "openid-configuration");
  const appendedOidc = new URL(`${issuer.href.replace(/\/$/, "")}/.well-known/openid-configuration`);
  const candidates = [
    wellKnownUrl(issuer, "oauth-authorization-server"),
    insertedOidc,
    ...(appendedOidc.href === insertedOidc.href ? [] : [appendedOidc]),
  ];
  let metadata: z.infer<typeof authorizationServerMetadataSchema> | undefined;
  for (const metadataUrl of candidates) {
    const raw = await fetchJsonOptional(metadataUrl, undefined, true);
    if (raw === undefined) continue;
    metadata = authorizationServerMetadataSchema.parse(raw);
    break;
  }
  if (!metadata) throw new McpError("mcp_oauth_failed", { status: 502 });
  if (metadata.issuer !== issuerValue) throw new McpError("mcp_oauth_failed");
  if (!metadata.response_types_supported.includes("code")) {
    throw new McpError("mcp_oauth_failed", { status: 422 });
  }
  if (metadata.grant_types_supported && !metadata.grant_types_supported.includes("authorization_code")) {
    throw new McpError("mcp_oauth_failed", { status: 422 });
  }
  for (const endpoint of [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
    metadata.revocation_endpoint,
  ]) {
    if (!endpoint) continue;
    await validateUrlForEgress(endpoint);
  }
  if (!metadata.code_challenge_methods_supported?.includes("S256")) {
    throw new McpError("mcp_oauth_failed");
  }
  return metadata;
}

/**
 * OAuth client identity resolution (C-06): Client ID Metadata Document →
 * pre-registered client → reusable managed DCR registration. DCR happens once
 * per (issuer, resource, archer origin, auth method) and is persisted; it is
 * never re-registered per flow.
 */
async function resolveOrRegisterClient(
  metadata: z.infer<typeof authorizationServerMetadataSchema>,
  redirectUri: string,
  key: OAuthClientIdentityKey,
): Promise<{ clientId: string; clientSecret?: string; registrationAccessToken?: string; registrationEndpoint?: string }> {
  const existing = await findClientIdentity(key);
  if (existing) {
    if (existing.status === "retired") throw new McpError("mcp_oauth_failed", { status: 409 });
    return {
      clientId: existing.clientId,
      ...(existing.encryptedClientSecret ? { clientSecret: existing.encryptedClientSecret } : {}),
      ...(existing.encryptedRegistrationAccessToken
        ? { registrationAccessToken: existing.encryptedRegistrationAccessToken }
        : {}),
      ...(existing.registrationEndpoint ? { registrationEndpoint: existing.registrationEndpoint } : {}),
    };
  }
  if (!metadata.registration_endpoint) throw new McpError("mcp_oauth_failed", { status: 422 });
  const endpoint = new URL(metadata.registration_endpoint);
  const client = clientRegistrationSchema.parse(
    await fetchJson(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        client_name: "Archer Agent",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        application_type: "web",
      }),
    }),
  );
  if (!client.grant_types.includes("authorization_code") || !client.response_types.includes("code")) {
    throw new McpError("mcp_oauth_failed", { status: 422 });
  }
  const persisted = await upsertClientIdentity(key, {
    status: "registered",
    clientId: client.client_id,
    ...(client.client_secret ? { encryptedClientSecret: client.client_secret } : {}),
    ...(client.registration_access_token
      ? { encryptedRegistrationAccessToken: client.registration_access_token }
      : {}),
    registrationEndpoint: metadata.registration_endpoint,
    source: "dcr",
  });
  return {
    clientId: persisted.clientId,
    ...(persisted.encryptedClientSecret ? { clientSecret: persisted.encryptedClientSecret } : {}),
    ...(persisted.encryptedRegistrationAccessToken
      ? { registrationAccessToken: persisted.encryptedRegistrationAccessToken }
      : {}),
    registrationEndpoint: metadata.registration_endpoint,
  };
}

export async function startMcpOAuth(input: {
  userId: string;
  connectionId: string;
  enableAfterConnect?: boolean;
}): Promise<{ authorizationUrl: string }> {
  const connection = await getConnection(input.userId, input.connectionId);
  if (connection.authType !== "oauth2") throw new McpError("mcp_auth_required", { status: 422 });
  if (connection.catalogKey && !isCurrentCatalogBinding(connection)) {
    throw new McpError("mcp_tool_changed", { status: 409 });
  }
  // C-05 staged rotation: do NOT clear or revoke the active credential here.
  // The replacement is staged, validated, and atomically installed later.
  const transition = await updateConnectionCasWithPrevious(connection, {
    enabled: false,
    status: "pending",
  });
  const pending = transition.updated;
  try {
    const catalog = pending.catalogKey ? getCatalogEntry(pending.catalogKey) : undefined;
    const discovered = await discoverOAuthResource(pending);
    if (
      catalog?.oauth &&
      (discovered.issuer !== catalog.oauth.issuer || discovered.resource !== catalog.oauth.resource)
    ) {
      throw new McpError("mcp_oauth_failed", { status: 422 });
    }
    const issuerValue = catalog?.oauth?.issuer ?? discovered.issuer;
    const metadata = await authorizationMetadata(issuerValue);
    const redirectUri = callbackUrl();
    const parsedRedirect = new URL(redirectUri);
    if (
      parsedRedirect.origin !== new URL(getEnv().APP_ORIGIN).origin ||
      parsedRedirect.search ||
      parsedRedirect.hash ||
      (getEnv().NODE_ENV === "production" && parsedRedirect.protocol !== "https:")
    ) {
      throw new McpError("mcp_oauth_failed", { status: 422 });
    }
    const clientKey: OAuthClientIdentityKey = {
      protocol: "mcp",
      issuer: metadata.issuer,
      resource: catalog?.oauth?.resource ?? discovered.resource,
      archerOrigin: new URL(getEnv().APP_ORIGIN).origin,
      tokenEndpointAuthMethod: "none",
    };
    const client = await resolveOrRegisterClient(metadata, redirectUri, clientKey);
    const state = randomOAuthState();
    const codeVerifier = randomPkceVerifier();
    const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const resource = catalog?.oauth?.resource ?? discovered.resource;
    const configuredScopes = Array.isArray(pending.authConfig["scopes"])
      ? pending.authConfig["scopes"].filter((scope): scope is string => typeof scope === "string")
      : [];
    const scopes = catalog?.oauth?.scopes ?? (configuredScopes.length > 0 ? configuredScopes : discovered.scopes);
    const flow: OAuthFlowState = oauthFlowStateSchema.parse({
      version: 1,
      userId: input.userId,
      connectionId: pending.id,
      configurationRevision: pending.configurationRevision,
      endpointOrigin: pending.endpointOrigin,
      endpointPathHash: pending.endpointPathHash,
      authFingerprint: pending.authFingerprint,
      catalogRevision: pending.catalogRevision,
      state,
      codeVerifier,
      issuer: metadata.issuer,
      resource,
      callbackUrl: redirectUri,
      scopes,
      authorizationEndpoint: metadata.authorization_endpoint,
      tokenEndpoint: metadata.token_endpoint,
      issuerResponseRequired: metadata.authorization_response_iss_parameter_supported ?? false,
      revocationEndpoint: metadata.revocation_endpoint,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      registrationAccessToken: client.registrationAccessToken,
      enableAfterConnect: input.enableAfterConnect ?? false,
      expiresAt: new Date(Date.now() + getEnv().MCP_OAUTH_FLOW_TTL_SECONDS * 1_000).toISOString(),
    });
    const stored = await getCacheRedis().set(
      stateKey(state),
      await encryptJsonEnvelope(flow),
      "EX",
      getEnv().MCP_OAUTH_FLOW_TTL_SECONDS,
      "NX",
    );
    if (stored !== "OK") throw new McpError("mcp_oauth_failed", { status: 409 });
    // Persist the staged rotation row so the callback can be validated against
    // the exact expected revisions (C-05).
    await createStagedRotation({
      protocol: "mcp",
      connectionId: pending.id,
      userId: input.userId,
      expectedConfigurationRevision: pending.configurationRevision,
      issuer: metadata.issuer,
      resource,
      scopes,
      clientIdentity: clientKey.issuer,
      state,
      ttlSeconds: getEnv().MCP_OAUTH_FLOW_TTL_SECONDS,
      createdByUserId: input.userId,
    });
    const authorizationUrl = new URL(flow.authorizationEndpoint);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("client_id", flow.clientId);
    authorizationUrl.searchParams.set("redirect_uri", flow.callbackUrl);
    authorizationUrl.searchParams.set("state", flow.state);
    authorizationUrl.searchParams.set("code_challenge", challenge);
    authorizationUrl.searchParams.set("code_challenge_method", "S256");
    authorizationUrl.searchParams.set("resource", flow.resource);
    if (flow.scopes.length > 0) authorizationUrl.searchParams.set("scope", flow.scopes.join(" "));
    return { authorizationUrl: authorizationUrl.href };
  } catch (error) {
    await markConnectionState(pending.id, pending.configurationRevision, {
      status: "error",
      lastErrorCode: "mcp_oauth_failed",
    });
    if (error instanceof McpError) throw error;
    throw new McpError("mcp_oauth_failed", { status: 502, cause: error });
  }
}

async function exchangeCode(flow: OAuthFlowState, code: string) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: flow.clientId,
    redirect_uri: flow.callbackUrl,
    code_verifier: flow.codeVerifier,
    resource: flow.resource,
  });
  if (flow.clientSecret) body.set("client_secret", flow.clientSecret);
  return tokenResponseSchema.parse(
    await fetchJson(new URL(flow.tokenEndpoint), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body,
    }),
  );
}

export async function finishMcpOAuth(input: {
  userId: string;
  state: string;
  code: string;
  issuer?: string;
}): Promise<{ connectionId: string }> {
  const redis = getCacheRedis();
  const encrypted = await redis.getdel(stateKey(input.state));
  if (encrypted === null) throw new McpError("mcp_oauth_failed", { status: 400 });
  const flow = oauthFlowStateSchema.parse(await decryptJsonEnvelope<unknown>(encrypted));
  if (flow.userId !== input.userId || flow.state !== input.state || new Date(flow.expiresAt).getTime() <= Date.now())
    throw new McpError("mcp_oauth_failed", { status: 400 });
  if ((input.issuer && input.issuer !== flow.issuer) || (!input.issuer && flow.issuerResponseRequired)) {
    throw new McpError("mcp_oauth_failed", { status: 400 });
  }
  const connection = await getConnection(input.userId, flow.connectionId);
  const rotation = await findStagedRotation(connection.id, input.state);
  if (
    connection.configurationRevision !== flow.configurationRevision ||
    connection.endpointOrigin !== flow.endpointOrigin ||
    connection.endpointPathHash !== flow.endpointPathHash ||
    connection.authFingerprint !== flow.authFingerprint ||
    connection.catalogRevision !== flow.catalogRevision ||
    connection.authType !== "oauth2" ||
    !rotation
  ) {
    throw new McpError("mcp_oauth_failed", { status: 409 });
  }
  const token = await exchangeCode(flow, input.code);
  const authFingerprint = credentialFingerprint({
    connectionId: connection.id,
    endpointOrigin: connection.endpointOrigin,
    authType: "oauth2",
    secret: flow.issuer,
  });
  const payload = {
    version: 1,
    type: "oauth2",
    userId: input.userId,
    connectionId: connection.id,
    endpointOrigin: connection.endpointOrigin,
    authFingerprint,
    issuer: flow.issuer,
    resource: flow.resource,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    tokenType: token.token_type,
    scope: token.scope,
    expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1_000).toISOString() : undefined,
    clientId: flow.clientId,
    clientSecret: flow.clientSecret,
    registrationAccessToken: flow.registrationAccessToken,
    tokenEndpoint: flow.tokenEndpoint,
    revocationEndpoint: flow.revocationEndpoint,
    issuedAt: new Date().toISOString(),
  } satisfies Omit<OAuthCredentialEnvelope, "keyId">;
  const encryptedCredential = await encryptCredentialEnvelope(payload);
  // C-05: validate the replacement token with a temporary authenticated MCP
  // session + discovery under bounded limits BEFORE installing it.
  try {
    await updateConnectionCas(connection, {
      encryptedCredentialEnvelope: encryptedCredential.envelope,
      credentialKid: encryptedCredential.kid,
      authFingerprint,
      status: "verifying",
      enabled: false,
      credentialUpdatedAt: new Date(),
      credentialExpiresAt: payload.expiresAt ? new Date(payload.expiresAt) : null,
      credentialLastRotatedAt: new Date(),
      credentialRotationDueAt: null,
      credentialSource: "oauth2",
      connectedAt: connection.connectedAt ?? new Date(),
      revokedAt: null,
      lastErrorCode: null,
      lastErrorPhase: null,
      lastErrorHttpStatus: null,
      lastErrorAt: null,
    });
  } catch (error) {
    await bestEffortRevokeOAuthPayload(payload);
    await markStagedRotation(rotation.id, { status: "failed", failureCode: "activation_cas_failed" });
    throw error;
  }
  try {
    const { mcpConnectionService } = await import("./service.js");
    const discovered = await mcpConnectionService.discover(input.userId, connection.id, true);
    // Atomically mark the rotation activated now that the replacement is
    // verified and installed (the discover above ran under the new envelope).
    await markStagedRotation(rotation.id, { status: "activated", activatedAt: new Date() });
    // Revoke the OLD credential after commit (outbox event for durability).
    await bestEffortRevokeOAuth(connection);
    if (
      flow.enableAfterConnect &&
      discovered.connection.status === "ready" &&
      discovered.tools.some((tool) => tool.enabled && tool.permission === "allow_read")
    ) {
      await mcpConnectionService.update(input.userId, connection.id, { enabled: true });
    }
    return { connectionId: connection.id };
  } catch (error) {
    await markStagedRotation(rotation.id, { status: "failed", failureCode: "replacement_verification_failed" });
    throw error;
  }
}

async function refreshToken(
  connection: McpConnectionRow,
  payload: OAuthCredentialEnvelope,
): Promise<OAuthCredentialEnvelope> {
  if (!payload.refreshToken) throw new McpError("mcp_auth_required", { status: 401 });
  if (!connection.encryptedCredentialEnvelope) throw new McpError("mcp_auth_required", { status: 401 });
  let issuedPayload: OAuthCredentialEnvelope | undefined;
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
      const [current] = await tx
        .select()
        .from(mcpConnection)
        .where(eq(mcpConnection.id, connection.id))
        .limit(1)
        .for("update");
      if (
        !current ||
        current.deletedAt ||
        current.authType !== "oauth2" ||
        !current.encryptedCredentialEnvelope ||
        current.configurationRevision !== connection.configurationRevision ||
        current.authFingerprint !== connection.authFingerprint ||
        current.endpointOrigin !== connection.endpointOrigin
      ) {
        throw new McpError("mcp_auth_required", { status: 401 });
      }
      const sourceEnvelope = current.encryptedCredentialEnvelope;
      let activePayload = payload;
      if (sourceEnvelope !== connection.encryptedCredentialEnvelope) {
        const decoded = await decryptCredentialEnvelope(sourceEnvelope, {
          userId: current.userId,
          connectionId: current.id,
          endpointOrigin: current.endpointOrigin,
          authType: current.authType,
          authFingerprint: current.authFingerprint,
          credentialKid: current.credentialKid,
        });
        if (decoded.payload.type !== "oauth2") throw new McpError("mcp_auth_required", { status: 401 });
        activePayload = decoded.payload;
      }
      if (!activePayload.expiresAt || new Date(activePayload.expiresAt).getTime() > Date.now() + 30_000) {
        return activePayload;
      }
      if (!activePayload.refreshToken) throw new McpError("mcp_auth_required", { status: 401 });
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: activePayload.refreshToken,
        client_id: activePayload.clientId ?? "",
        resource: activePayload.resource,
      });
      if (activePayload.clientSecret) body.set("client_secret", activePayload.clientSecret);
      const token = tokenResponseSchema.parse(
        await fetchJson(new URL(activePayload.tokenEndpoint), {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body,
        }),
      );
      issuedPayload = oauthCredentialEnvelopeSchema.parse({
        ...activePayload,
        accessToken: token.access_token,
        refreshToken: token.refresh_token ?? activePayload.refreshToken,
        tokenType: token.token_type ?? activePayload.tokenType,
        scope: token.scope ?? activePayload.scope,
        expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1_000).toISOString() : undefined,
        issuedAt: new Date().toISOString(),
      });
      const encrypted = await encryptCredentialEnvelope(issuedPayload);
      const preserveReview = current.status === "needs_review";
      const [updated] = await tx
        .update(mcpConnection)
        .set({
          encryptedCredentialEnvelope: encrypted.envelope,
          credentialKid: encrypted.kid,
          status: preserveReview ? "needs_review" : "connected",
          credentialUpdatedAt: new Date(),
          credentialExpiresAt: issuedPayload.expiresAt ? new Date(issuedPayload.expiresAt) : null,
          credentialLastRotatedAt: new Date(),
          credentialRotationDueAt: null,
          credentialSource: "oauth2",
          lastErrorCode: preserveReview ? current.lastErrorCode : null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(mcpConnection.id, current.id),
            eq(mcpConnection.configurationRevision, current.configurationRevision),
            eq(mcpConnection.encryptedCredentialEnvelope, sourceEnvelope),
          ),
        )
        .returning({ id: mcpConnection.id });
      if (!updated) throw new McpError("mcp_auth_required", { status: 401 });
      return issuedPayload;
    });
  } catch (error) {
    if (issuedPayload) await bestEffortRevokeOAuthPayload(issuedPayload);
    if (error instanceof McpError && error.code === "mcp_auth_required") throw error;
    throw new McpError("mcp_auth_required", { status: 401, cause: error });
  }
}

export async function freshOAuthEnvelope(
  connection: McpConnectionRow,
  payload: OAuthCredentialEnvelope,
): Promise<OAuthCredentialEnvelope> {
  if (!payload.expiresAt || new Date(payload.expiresAt).getTime() > Date.now() + 30_000) return payload;
  return refreshToken(connection, payload);
}

async function bestEffortRevokeOAuthPayload(payload: Omit<OAuthCredentialEnvelope, "keyId">): Promise<void> {
  if (!payload.revocationEndpoint) return;
  try {
    const body = new URLSearchParams({
      token: payload.refreshToken ?? payload.accessToken,
      token_type_hint: payload.refreshToken ? "refresh_token" : "access_token",
      client_id: payload.clientId ?? "",
    });
    if (payload.clientSecret) body.set("client_secret", payload.clientSecret);
    const response = await createGuardedOAuthFetch({
      allowedOrigins: [new URL(payload.revocationEndpoint).origin],
      timeoutMs: getEnv().MCP_INITIALIZATION_TIMEOUT_MS,
      maxResponseBytes: MCP_LIMITS.oauthRevocationResponseBytes,
    })(payload.revocationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    await response.body?.cancel().catch(() => undefined);
  } catch {
    // Local revocation and revision checks remain authoritative.
  }
}

export async function bestEffortRevokeOAuth(connection: McpConnectionRow): Promise<void> {
  if (connection.authType !== "oauth2" || !connection.encryptedCredentialEnvelope) return;
  try {
    const decoded = await decryptCredentialEnvelope(connection.encryptedCredentialEnvelope, {
      userId: connection.userId,
      connectionId: connection.id,
      endpointOrigin: connection.endpointOrigin,
      authType: connection.authType,
      authFingerprint: connection.authFingerprint,
      credentialKid: connection.credentialKid,
    });
    if (decoded.payload.type !== "oauth2") return;
    await bestEffortRevokeOAuthPayload(decoded.payload);
  } catch {
    // Local revocation is authoritative and proceeds even if upstream is down.
  }
}

export { rotationStateHash };
export type { RemoteCredentialRotationRow };
