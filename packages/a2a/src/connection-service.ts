import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getEnv } from "@robinhood-agent/config";
import { A2aError } from "./errors.js";
import { A2A_CATALOG_REVISION, A2A_POLICY_REVISION } from "./constants.js";
import { discoverAgentCard } from "./card-discovery.js";
import { normalizeAgentCard } from "./card-normalizer.js";
import { computeAgentCardFingerprints } from "./card-fingerprint.js";
import { verifyAgentCardSignatures } from "./card-trust.js";
import { selectedOutboundInterface, selectInterface, supportsOutboundInterface } from "./interface-selector.js";
import { getA2aCatalogEntry, a2aCatalogMatchesConnection } from "./catalog.js";
import { a2aCredentialBindingFingerprint } from "./credential-envelope.js";
import { encryptA2aCredentialEnvelope } from "./credential-envelope.js";
import {
  getAgentConnection,
  insertAgentConnection,
  insertAgentCardVersion,
  listAgentCardVersions,
  listAgentConnections,
  listAgentInterfaces,
  listAgentSkills,
  replaceAgentInterfaces,
  replaceAgentSkills,
  softDeleteAgentConnection,
  updateAgentConnectionCas,
  updateAgentSkillPolicyCas,
  publicAgentConnection,
  type A2aAgentConnectionRow,
  type A2aAgentSkillRow,
} from "./repository.js";
import {
  createA2aConnectionSchema,
  updateA2aConnectionSchema,
  updateA2aSkillPolicySchema,
  type CreateA2aConnectionInput,
  type UpdateA2aConnectionInput,
} from "./schemas.js";
import { canonicalizeRemoteUrl, isLocalHostname, redactedRemoteDiagnostic, RemoteBoundaryError } from "@robinhood-agent/remote-security";
import { db, auditEvent, type Transaction } from "@robinhood-agent/db";

/**
 * Outbound agent-connection management (§17.2-17.4): create, discover, test,
 * review, and remove remote-agent connections with Agent Card trust,
 * interface selection, skill review, and CAS-protected approvals. This is a
 * separate domain from MCP — never an MCP entry with a different icon.
 */
class A2aConnectionService {
  async list(userId: string) {
    const rows = await listAgentConnections(userId);
    const connections = rows.map((row) => publicAgentConnection(row));
    const attention = {
      needsReview: rows.filter((row) => row.status === "needs_review").length,
      authRequired: rows.filter((row) => row.status === "auth_required").length,
      unhealthy: rows.filter((row) => row.status === "unhealthy" || row.status === "error").length,
      ready: rows.filter((row) => row.status === "connected").length,
    };
    return { catalogRevision: A2A_CATALOG_REVISION, connections, attention };
  }

  async get(userId: string, connectionId: string) {
    const row = await getAgentConnection(userId, connectionId);
    const [interfaces, skills] = await Promise.all([listAgentInterfaces(row.id), listAgentSkills(row.id)]);
    return {
      connection: publicAgentConnection(row),
      interfaces: interfaces.map((iface) => ({
        id: iface.id,
        ordinal: iface.ordinal,
        binding: iface.binding,
        url: iface.url,
        protocolVersion: iface.protocolVersion,
        tenant: iface.tenant,
        interfaceFingerprint: iface.interfaceFingerprint,
        supportedByArcher: iface.supportedByArcher,
        selected: iface.selected,
      })),
      skills: skills.map(publicSkill),
    };
  }

  async create(userId: string, raw: unknown) {
    const input = createA2aConnectionSchema.parse(raw);
    let identity: ReturnType<typeof canonicalizeRemoteUrl>;
    try {
      identity = canonicalizeRemoteUrl(input.agentCardUrl);
    } catch (error) {
      if (error instanceof RemoteBoundaryError) throw new A2aError("a2a_malformed_request", { cause: error });
      throw error;
    }
    const { url: cardUrl, endpointUrlHash: cardUrlHash, pathHash: cardPathHash } = identity;
    if (cardUrl.search || isLocalHostname(cardUrl.hostname)) throw new A2aError("a2a_malformed_request");
    const id = randomUUID();
    const credentials = await credentialFields(input, userId, id, cardUrl.origin);
    // The pending row is the durable discovery request. Creating it does not
    // depend on a second write to Valkey succeeding.
    const row = await db.transaction(async (tx) => {
      const saved = await insertAgentConnection(tx, {
        id, userId, source: "custom", label: input.displayName,
        cardUrl: cardUrl.href, cardUrlHash, cardOrigin: cardUrl.origin, cardPathHash,
        selectedBinding: input.preferredBinding ?? null,
        ...credentials,
      });
      await recordAudit({ userId, eventType: "a2a.connection.created", entityId: id, summary: `Created agent connection ${saved.label}` }, tx);
      return saved;
    });
    return { connection: publicAgentConnection(row), interfaces: [], skills: [] };
  }

  async discover(userId: string, connectionId: string, expectedConfigurationRevision?: string): Promise<void> {
    const row = await getAgentConnection(userId, connectionId);
    if (expectedConfigurationRevision !== undefined &&
        (String(row.configurationRevision) !== expectedConfigurationRevision || (!row.enabled && row.status !== "pending"))) return;
    if (row.revokedAt) throw new A2aError("a2a_connection_unauthorized", { status: 403 });
    let card: Awaited<ReturnType<typeof discoverAgentCard>>;
    let normalized: ReturnType<typeof normalizeAgentCard>;
    try {
      card = await discoverAgentCard(row.cardUrl);
      normalized = normalizeAgentCard(card);
    } catch (error) {
      const now = new Date();
      await updateAgentConnectionCas(row, { lastTestedAt: now, lastErrorAt: now });
      throw error;
    }
    const fingerprints = computeAgentCardFingerprints(card);
    const catalog = row.catalogKey ? getA2aCatalogEntry(row.catalogKey) : undefined;
    const allowUnsigned = getEnv().A2A_ALLOW_UNSIGNED_CUSTOM_AGENTS && row.source === "custom";
    const rejectTrust = async () => {
      const now = new Date();
      await updateAgentConnectionCas(row, {
        status: "error", enabled: false, trustStatus: "verification_failed",
        signatureMetadata: {}, lastTestedAt: now, lastErrorAt: now,
      }, { incrementConfiguration: true });
    };
    let signature: Awaited<ReturnType<typeof verifyAgentCardSignatures>>;
    try {
      signature = await verifyAgentCardSignatures(card, {
        ...(catalog ? { requireVerifiedSignerKids: catalog.requiredVerifiedSignerKids } : {}),
        allowUnsigned,
      });
    } catch (error) {
      if (error instanceof A2aError && ["a2a_card_unsigned", "a2a_card_signature_failed"].includes(error.code)) {
        await rejectTrust();
      }
      throw error;
    }
    if (signature.trustStatus === "verification_failed") {
      await rejectTrust();
      throw new A2aError("a2a_card_signature_failed");
    }
    const credentialOrigin = row.authType === "none" ? null : row.cardOrigin;
    const selected = selectInterface(normalized.interfaces, row.selectedBinding, credentialOrigin);
    const catalogMismatch = catalog ? a2aCatalogMatchesConnection(catalog, {
      cardOrigin: row.cardOrigin,
      selectedBinding: selected?.binding ?? null,
      selectedProtocolVersion: selected?.protocolVersion ?? null,
      cardUrl: row.cardUrl,
      trustStatus: signature.trustStatus,
      signatureMetadata: { verifiedKids: signature.verifiedKids },
    }) : null;
    const now = new Date();
    const unchanged = row.publicCardFingerprint === fingerprints.aggregateFingerprint &&
      row.selectedBinding === (selected?.binding ?? null) && row.selectedInterfaceUrl === (selected?.url ?? null) &&
      row.selectedInterfaceOrigin === (selected?.origin ?? null) &&
      row.selectedProtocolVersion === (selected?.protocolVersion ?? null) && row.selectedTenant === (selected?.tenant ?? null) &&
      row.trustStatus === signature.trustStatus && (selected !== undefined || row.status === "error");
    if (unchanged && catalogMismatch === null) {
      await updateAgentConnectionCas(row, selected
        ? { lastTestedAt: now, lastHealthyAt: now, lastErrorAt: null }
        : { lastTestedAt: now, lastErrorAt: now });
      if (!selected) throw new A2aError("a2a_interface_unsupported");
      return;
    }
    const needsReview = signature.trustStatus === "unsigned" || normalized.skills.length > 0;
    await db.transaction(async (tx) => {
      const saved = await updateAgentConnectionCas(
        row,
        {
          status: !selected || catalogMismatch ? "error" : needsReview ? "needs_review" : hasConnectionCredential(row) ? "connected" : "auth_required",
          enabled: false,
          trustStatus: signature.trustStatus,
          signatureMetadata: { verifiedKids: signature.verifiedKids, verifiedAt: now.toISOString() },
          capabilityMetadata: normalized.capabilities,
          securityMetadata: { schemes: normalized.securitySchemes, requirements: normalized.securityRequirements },
          publicCardFingerprint: fingerprints.aggregateFingerprint,
          selectedBinding: selected?.binding ?? null,
          selectedInterfaceUrl: selected?.url ?? null,
          selectedInterfaceOrigin: selected?.origin ?? null,
          selectedInterfacePathHash: selected?.pathHash ?? null,
          selectedProtocolVersion: selected?.protocolVersion ?? null,
          selectedTenant: selected?.tenant ?? null,
          discoveredAt: now,
          lastTestedAt: now,
          lastHealthyAt: selected && !catalogMismatch ? now : row.lastHealthyAt,
          lastErrorAt: selected && !catalogMismatch ? null : now,
        },
        { incrementCard: true },
        tx,
      );
      await replaceAgentInterfaces(tx, {
        connectionId: row.id,
        cardRevision: saved.cardRevision,
        interfaces: normalized.interfaces.map((iface, index) => ({
          ordinal: index,
          binding: iface.binding,
          url: iface.url,
          origin: iface.origin,
          pathHash: iface.pathHash,
          protocolVersion: iface.protocolVersion,
          tenant: iface.tenant,
          extensionMetadata: iface.extensionMetadata,
          interfaceFingerprint: iface.interfaceFingerprint,
          supportedByArcher: supportsOutboundInterface(iface, credentialOrigin),
          selected: iface.interfaceFingerprint === selected?.interfaceFingerprint,
        })),
      });
      await replaceAgentSkills(tx, {
        connectionId: row.id,
        cardRevision: saved.cardRevision,
        fetchedAt: now,
        skills: normalized.skills.map((skill) => ({
          skillId: skill.id,
          modelToolName: skill.id,
          manifestJson: skill,
          name: skill.name,
          description: skill.description,
          tags: skill.tags,
          examples: skill.examples,
          inputModes: skill.inputModes,
          outputModes: skill.outputModes,
          securityRequirements: skill.securityRequirements,
          extensionMetadata: skill.extensionMetadata,
          identityFingerprint: fingerprints.identityFingerprint,
          manifestFingerprint: fingerprints.skillFingerprints[skill.id] ?? "",
          modeFingerprint: createHash("sha256").update(JSON.stringify([skill.inputModes, skill.outputModes])).digest("hex"),
          securityFingerprint: createHash("sha256").update(JSON.stringify(skill.securityRequirements)).digest("hex"),
          extensionFingerprint: createHash("sha256").update(JSON.stringify(skill.extensionMetadata)).digest("hex"),
          aggregateFingerprint: fingerprints.skillFingerprints[skill.id] ?? "",
          policyRevision: A2A_POLICY_REVISION,
          risk: "public_read_context",
        })),
      });
      await insertAgentCardVersion(tx, {
        connectionId: row.id,
        kind: "public",
        revision: saved.cardRevision,
        fetchedAt: now,
        canonicalCardJson: card as unknown as Record<string, unknown>,
        canonicalFingerprint: fingerprints.aggregateFingerprint,
        identityFingerprint: fingerprints.identityFingerprint,
        interfaceSetFingerprint: fingerprints.interfaceSetFingerprint,
        selectedInterfaceFingerprint: selected?.interfaceFingerprint ?? null,
        capabilityFingerprint: fingerprints.capabilityFingerprint,
        securityFingerprint: fingerprints.securityFingerprint,
        skillFingerprints: fingerprints.skillFingerprints,
        signatureSetFingerprint: fingerprints.signatureSetFingerprint,
        signatureResult: signature.trustStatus,
        verifiedSignerKids: signature.verifiedKids,
        keySourceIdentity: signature.keySourceIdentity,
        redactedDiagnostics: {},
      });
      await recordAudit({
        userId,
        eventType: "a2a.connection.discovered",
        entityId: row.id,
        summary: `Discovered Agent Card for ${row.label} (trust ${signature.trustStatus})`,
        metadata: { trustStatus: signature.trustStatus, cardFingerprint: fingerprints.aggregateFingerprint.slice(0, 16) },
      }, tx);
    });
    if (!selected || catalogMismatch) throw new A2aError("a2a_interface_unsupported");
  }

  async test(userId: string, connectionId: string) {
    await getAgentConnection(userId, connectionId);
    // Test performs a fresh bounded discovery; failures surface as
    // structured diagnostics.
    try {
      await this.discover(userId, connectionId);
      return { ok: true };
    } catch (error) {
      const diagnostic = redactedRemoteDiagnostic(error, {
        operation: "a2a.connection.test",
        correlationId: connectionId,
        fallbackCode: "a2a_card_discovery_failed",
      });
      throw new A2aError("a2a_card_discovery_failed", { status: 502, detail: diagnostic.safeDetail });
    }
  }

  async update(userId: string, connectionId: string, raw: unknown) {
    const input = updateA2aConnectionSchema.parse(raw);
    const row = await getAgentConnection(userId, connectionId);
    const patch: Partial<typeof row> = {};
    if (input.displayName !== undefined) patch.label = input.displayName;
    if (input.credential) {
      const fields = await credentialFields({ credential: input.credential }, userId, row.id, row.cardOrigin);
      Object.assign(patch, fields);
      patch.status = input.credential.type === "oauth2" ? "auth_required" : "needs_review";
      patch.enabled = false;
      patch.credentialExpiresAt = null;
    }
    if (input.enabled === true) {
      const catalog = row.catalogKey ? getA2aCatalogEntry(row.catalogKey) : undefined;
      if (input.credential || row.trustStatus === "verification_failed" || row.revokedAt ||
          row.configurationRevision !== input.expectedConfigurationRevision || row.cardRevision !== input.expectedCardRevision ||
          !["connected", "needs_review"].includes(row.status) || !hasConnectionCredential(row) ||
          (row.source === "catalog" && (!catalog || a2aCatalogMatchesConnection(catalog, row) !== null)) ||
          !selectedOutboundInterface(row, await listAgentInterfaces(row.id)) ||
          !(await listAgentSkills(row.id)).some((skill) => skill.cardRevision === row.cardRevision &&
            !skill.removedAt && skill.enabled && skill.permission === "allow_delegate" &&
            skill.allowedDataScopes.includes("user_instruction") &&
            skill.driftStatus === "approved" && skill.approvedFingerprint === skill.aggregateFingerprint &&
            (skill.risk === "public_read_context" || skill.risk === "private_read_context"))) {
        throw new A2aError("a2a_connection_unauthorized", { status: 409 });
      }
      patch.enabled = true;
      patch.status = "connected";
    } else if (input.enabled === false) {
      patch.enabled = false;
    }
    const updated = await updateAgentConnectionCas(row, patch, { incrementConfiguration: true, incrementAuth: !!input.credential });
    if (input.credential && input.credential.type !== "oauth2") {
      await this.discover(userId, updated.id);
    }
    return this.get(userId, updated.id);
  }

  async remove(userId: string, connectionId: string): Promise<void> {
    const row = await getAgentConnection(userId, connectionId);
    await softDeleteAgentConnection(row);
    await recordAudit({ userId, eventType: "a2a.connection.removed", entityId: row.id, summary: `Removed agent connection ${row.label}` });
  }

  async cardHistory(userId: string, connectionId: string) {
    await getAgentConnection(userId, connectionId);
    const versions = await listAgentCardVersions(connectionId);
    return versions.map((version) => ({
      kind: version.kind,
      revision: version.revision,
      fetchedAt: version.fetchedAt.toISOString(),
      canonicalFingerprint: version.canonicalFingerprint,
      signatureResult: version.signatureResult,
      verifiedSignerKids: version.verifiedSignerKids,
      supersededAt: version.supersededAt?.toISOString() ?? null,
    }));
  }

  async updateSkillPolicy(userId: string, connectionId: string, skillId: string, raw: unknown) {
    const input = updateA2aSkillPolicySchema.parse(raw);
    const row = await getAgentConnection(userId, connectionId);
    if (row.trustStatus === "verification_failed") {
      throw new A2aError("a2a_card_signature_failed", { status: 409 });
    }
    const skill = (await listAgentSkills(row.id)).find((candidate) => candidate.skillId === skillId);
    if (!skill) throw new A2aError("a2a_connection_not_found", { status: 404 });
    if (skill.risk === "external_action_possible" || skill.risk === "blocked") {
      if (input.permission === "allow_delegate") {
        throw new A2aError("a2a_skill_policy_denied", { status: 403 });
      }
    }
    const updated = await updateAgentSkillPolicyCas(row, {
      skillId,
      expectedConfigurationRevision: input.expectedConfigurationRevision,
      expectedCardRevision: input.expectedCardRevision,
      expectedDiscoveredFingerprint: input.expectedDiscoveredFingerprint,
      permission: input.permission,
      enabled: input.enabled,
      allowedDataScopes: input.allowedDataScopes,
      reviewerUserId: userId,
      policyRevision: A2A_POLICY_REVISION,
    });
    await recordAudit({
      userId,
      eventType: "a2a.skill.policy.updated",
      entityId: row.id,
      summary: `Skill ${skillId} policy set to ${input.permission}`,
      metadata: { skillId, permission: input.permission, enabled: input.enabled },
    });
    return publicSkill(updated);
  }

  /**
   * A2A outbound OAuth initiation (§5.6 applied to A2A): reads the card's
   * declared OAuth2 security scheme, creates a staged rotation (never clearing
   * the active credential), and returns the authorization URL. Unsupported or
   * absent OAuth2 declarations are rejected explicitly.
   */
  async startOAuth(userId: string, connectionId: string): Promise<{ authorizationUrl: string }> {
    const row = await getAgentConnection(userId, connectionId);
    const schemes = row.securityMetadata?.["schemes"];
    const oauthScheme = findOAuth2Scheme(schemes);
    if (!oauthScheme) throw new A2aError("a2a_interface_unsupported", { status: 422 });
    const issuer =
      typeof oauthScheme["oauth2MetadataUrl"] === "string" ? oauthScheme["oauth2MetadataUrl"] : undefined;
    const state = randomBytes(32).toString("base64url");
    const { createA2aStagedRotation } = await import("./credential-rotation.js");
    const rotationInput: Parameters<typeof createA2aStagedRotation>[0] = {
      connectionId: row.id,
      userId,
      expectedConfigurationRevision: row.configurationRevision,
      resource: row.selectedInterfaceOrigin ?? row.cardOrigin,
      clientIdentity: row.cardOrigin,
      state,
      ttlSeconds: getEnv().MCP_OAUTH_FLOW_TTL_SECONDS,
    };
    if (row.authRevision !== undefined) rotationInput.expectedAuthRevision = row.authRevision;
    if (issuer !== undefined) rotationInput.issuer = issuer;
    await createA2aStagedRotation(rotationInput);
    const authorizationEndpoint = resolveAuthorizationEndpoint(oauthScheme, issuer);
    const authorizationUrl = new URL(authorizationEndpoint);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("client_id", "archer-a2a");
    authorizationUrl.searchParams.set("state", state);
    authorizationUrl.searchParams.set("redirect_uri", new URL("/api/connections/agents/oauth/callback", getEnv().APP_ORIGIN).href);
    return { authorizationUrl: authorizationUrl.href };
  }

  /** Staged credential rotation for an A2A connection (§5.6). */
  async rotateCredential(userId: string, connectionId: string): Promise<{ ok: boolean }> {
    const row = await getAgentConnection(userId, connectionId);
    if (row.authType === "oauth2") {
      await this.startOAuth(userId, connectionId);
      return { ok: true };
    }
    throw new A2aError("a2a_interface_unsupported", { status: 422, detail: "only oauth2 credentials are rotated here" });
  }

  async diagnostics(userId: string, connectionId: string) {
    const row = await getAgentConnection(userId, connectionId);
    return {
      connectionId: row.id,
      configurationRevision: row.configurationRevision,
      cardRevision: row.cardRevision,
      authRevision: row.authRevision,
      trustStatus: row.trustStatus,
      status: row.status,
      lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
      lastHealthyAt: row.lastHealthyAt?.toISOString() ?? null,
      lastDiscoveredAt: row.discoveredAt?.toISOString() ?? null,
      credentialExpiresAt: row.credentialExpiresAt?.toISOString() ?? null,
      signatureMetadata: row.signatureMetadata,
    };
  }
}

function hasConnectionCredential(row: A2aAgentConnectionRow): boolean {
  return row.authType === "none" || (
    row.encryptedCredentialEnvelope !== null && row.credentialKid !== null &&
    (row.credentialExpiresAt === null || row.credentialExpiresAt.getTime() > Date.now())
  );
}

function publicSkill(skill: A2aAgentSkillRow) {
  return {
    skillId: skill.skillId,
    name: skill.name,
    description: skill.description,
    tags: skill.tags,
    inputModes: skill.inputModes,
    outputModes: skill.outputModes,
    manifestFingerprint: skill.manifestFingerprint,
    aggregateFingerprint: skill.aggregateFingerprint,
    approvedFingerprint: skill.approvedFingerprint,
    permission: skill.permission,
    risk: skill.risk,
    enabled: skill.enabled,
    driftStatus: skill.driftStatus,
    allowedDataScopes: skill.allowedDataScopes,
    policyReason: skill.policyReason,
    firstSeenAt: skill.firstSeenAt.toISOString(),
    lastSeenAt: skill.lastSeenAt.toISOString(),
    removedAt: skill.removedAt?.toISOString() ?? null,
  };
}

async function credentialFields(
  input: CreateA2aConnectionInput | UpdateA2aConnectionInput,
  userId: string,
  connectionId: string,
  origin: string,
): Promise<{
  authType: "none" | "bearer" | "api_key_header" | "oauth2";
  authConfig: Record<string, unknown>;
  encryptedCredentialEnvelope: string | null;
  credentialKid: string | null;
  authFingerprint: string;
}> {
  const credential = "credential" in input ? input.credential : undefined;
  if (!credential || credential.type === "none") {
    return {
      authType: "none",
      authConfig: {},
      encryptedCredentialEnvelope: null,
      credentialKid: null,
      authFingerprint: a2aCredentialBindingFingerprint({
        protocol: "a2a",
        connectionId,
        endpointOrigin: origin,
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
      authFingerprint: a2aCredentialBindingFingerprint({
        protocol: "a2a",
        connectionId,
        endpointOrigin: origin,
        authType: "oauth2",
        ...(credential.issuer ? { issuer: credential.issuer } : {}),
      }),
    };
  }
  const authFingerprint = a2aCredentialBindingFingerprint({
    protocol: "a2a",
    connectionId,
    endpointOrigin: origin,
    authType: credential.type,
    ...(credential.type === "api_key_header" ? { headerName: credential.headerName } : {}),
  });
  const envelope =
    credential.type === "api_key_header"
      ? await encryptA2aCredentialEnvelope({
          version: 1,
          type: "api_key_header",
          headerName: credential.headerName,
          userId,
          connectionId,
          authFingerprint,
          token: credential.token,
          issuedAt: new Date().toISOString(),
        })
      : await encryptA2aCredentialEnvelope({
          version: 1,
          type: "bearer",
          userId,
          connectionId,
          authFingerprint,
          token: credential.token,
          issuedAt: new Date().toISOString(),
        });
  return {
    authType: credential.type,
    authConfig: credential.type === "api_key_header" ? { headerName: credential.headerName } : {},
    encryptedCredentialEnvelope: envelope.envelope,
    credentialKid: envelope.kid,
    authFingerprint,
  };
}

/** Find the OAuth2 security scheme from the persisted card security
 *  metadata (schemes are the SDK SecurityScheme oneof objects). */
function findOAuth2Scheme(schemes: unknown): Record<string, unknown> | undefined {
  if (!schemes || typeof schemes !== "object") return undefined;
  const record = schemes as Record<string, unknown>;
  for (const value of Object.values(record)) {
    if (!value || typeof value !== "object") continue;
    const scheme = value as Record<string, unknown>;
    const inner = scheme["scheme"] ?? scheme;
    if (inner && typeof inner === "object") {
      const caseValue = (inner as Record<string, unknown>)["$case"];
      if (caseValue === "oauth2SecurityScheme") {
        const oauth = (inner as Record<string, unknown>)["value"];
        return typeof oauth === "object" && oauth !== null ? (oauth as Record<string, unknown>) : undefined;
      }
    }
  }
  return undefined;
}

function resolveAuthorizationEndpoint(oauthScheme: Record<string, unknown>, issuer?: string): string {
  const flows = oauthScheme["flows"];
  const authorizationCode = flows && typeof flows === "object" ? (flows as Record<string, unknown>)["authorizationCode"] : undefined;
  if (authorizationCode && typeof authorizationCode === "object") {
    const url = (authorizationCode as Record<string, unknown>)["authorizationUrl"];
    if (typeof url === "string" && url.startsWith("https://")) return url;
  }
  if (issuer) {
    const base = issuer.replace(/\/$/, "");
    return `${base}/authorize`;
  }
  throw new A2aError("a2a_interface_unsupported", { status: 422 });
}

/** Emit a management audit event (§15.3 step 12). Never logs credentials or
 *  tokens. */
async function recordAudit(input: {
  userId: string;
  eventType: string;
  entityId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}, tx?: Transaction): Promise<void> {
  await (tx ?? db)
    .insert(auditEvent)
    .values({
      userId: input.userId,
      actorType: "user",
      actorId: input.userId,
      eventType: input.eventType,
      entityType: "a2a_agent_connection",
      entityId: input.entityId as never,
      summary: input.summary.slice(0, 500),
      metadataRedacted: input.metadata ?? {},
    });
}

export const a2aConnectionService = new A2aConnectionService();
