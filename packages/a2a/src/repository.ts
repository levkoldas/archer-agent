import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  a2aAgentCardVersion,
  a2aAgentConnection,
  a2aAgentInterface,
  a2aAgentSkill,
  a2aPrincipal,
  a2aServiceToken,
  db,
} from "@robinhood-agent/db";
import type { Transaction } from "@robinhood-agent/db";
import { A2aError } from "./errors.js";
import type { A2aBinding } from "./constants.js";

export type A2aAgentConnectionRow = typeof a2aAgentConnection.$inferSelect;
type A2aAgentInterfaceRow = typeof a2aAgentInterface.$inferSelect;
type A2aAgentCardVersionRow = typeof a2aAgentCardVersion.$inferSelect;
export type A2aAgentSkillRow = typeof a2aAgentSkill.$inferSelect;
export type A2aPrincipalRow = typeof a2aPrincipal.$inferSelect;
export type A2aServiceTokenRow = typeof a2aServiceToken.$inferSelect;

type NewA2aAgentConnection = Omit<typeof a2aAgentConnection.$inferInsert, "createdAt" | "updatedAt">;
type NewA2aPrincipal = Omit<typeof a2aPrincipal.$inferInsert, "createdAt" | "updatedAt">;

export function publicAgentConnection(row: A2aAgentConnectionRow) {
  return {
    id: row.id,
    userId: row.userId,
    source: row.source,
    catalogKey: row.catalogKey,
    label: row.label,
    cardUrl: row.cardUrl,
    cardOrigin: row.cardOrigin,
    selectedBinding: row.selectedBinding,
    selectedInterfaceUrl: row.selectedInterfaceUrl,
    selectedProtocolVersion: row.selectedProtocolVersion,
    selectedTenant: row.selectedTenant,
    authType: row.authType,
    authHeaderName: typeof row.authConfig["headerName"] === "string" ? row.authConfig["headerName"] : null,
    oauthIssuer: typeof row.authConfig["issuer"] === "string" ? row.authConfig["issuer"] : null,
    oauthScopes: Array.isArray(row.authConfig["scopes"])
      ? row.authConfig["scopes"].filter((scope): scope is string => typeof scope === "string")
      : [],
    enabled: row.enabled,
    status: row.status,
    configurationRevision: row.configurationRevision,
    cardRevision: row.cardRevision,
    authRevision: row.authRevision,
    trustStatus: row.trustStatus,
    publicCardFingerprint: row.publicCardFingerprint,
    extendedCardFingerprint: row.extendedCardFingerprint,
    discoveredAt: row.discoveredAt?.toISOString() ?? null,
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
    lastHealthyAt: row.lastHealthyAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    credentialExpiresAt: row.credentialExpiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Principals (§9.4, §10.1)
// ---------------------------------------------------------------------------

export async function findPrincipal(input: {
  kind: "oidc_subject" | "service_token" | "internal_user";
  issuer: string | null;
  subject: string;
  tenantId: string;
}): Promise<A2aPrincipalRow | undefined> {
  const normalizedIssuer = input.issuer ?? "archer-internal";
  const [row] = await db
    .select()
    .from(a2aPrincipal)
    .where(
      and(
        eq(a2aPrincipal.kind, input.kind),
        eq(a2aPrincipal.issuer, normalizedIssuer),
        eq(a2aPrincipal.subject, input.subject),
        eq(a2aPrincipal.tenantId, input.tenantId),
      ),
    )
    .limit(1);
  return row;
}

export async function upsertPrincipal(input: NewA2aPrincipal): Promise<A2aPrincipalRow> {
  // Single INSERT ... ON CONFLICT DO UPDATE ... RETURNING replaces the
  // SELECT-then-INSERT/UPDATE round trip. The conflict target is the
  // `a2a_principal_identity_unique` index (kind, issuer, subject, tenantId);
  // the update set preserves the previous SELECT/UPDATE semantics exactly.
  const now = new Date();
  const [row] = await db
    .insert(a2aPrincipal)
    .values({
      ...input,
      issuer: input.issuer ?? "archer-internal",
      lastSeenAt: input.lastSeenAt ?? now,
    })
    .onConflictDoUpdate({
      target: [a2aPrincipal.kind, a2aPrincipal.issuer, a2aPrincipal.subject, a2aPrincipal.tenantId],
      set: {
        // userId is only touched when the caller provides one (matches the
        // previous conditional update).
        ...(input.userId ? { userId: input.userId } : {}),
        // status/scopePolicy only change when the caller provides them;
        // otherwise the existing row's values are preserved.
        ...(input.status !== undefined ? { status: sql.raw("excluded.status") } : {}),
        ...(input.scopePolicy !== undefined ? { scopePolicy: sql.raw("excluded.scope_policy") } : {}),
        lastSeenAt: now,
        updatedAt: now,
      },
    })
    .returning();
  if (!row) throw new A2aError("a2a_internal_error", { status: 500 });
  return row;
}

// ---------------------------------------------------------------------------
// Service tokens (§9.3, §10.2)
// ---------------------------------------------------------------------------

export function findActiveServiceTokenCandidates(publicIds: string[]) {
  return db
    .select({ token: a2aServiceToken, principal: a2aPrincipal })
    .from(a2aServiceToken)
    .innerJoin(a2aPrincipal, eq(a2aPrincipal.id, a2aServiceToken.principalId))
    .where(and(
      inArray(a2aServiceToken.publicId, publicIds),
      isNull(a2aServiceToken.revokedAt),
      or(isNull(a2aServiceToken.expiresAt), gt(a2aServiceToken.expiresAt, sql`now()`)),
      eq(a2aPrincipal.status, "active"),
    ));
}

export async function insertServiceToken(
  values: Omit<typeof a2aServiceToken.$inferInsert, "id" | "createdAt" | "updatedAt">,
): Promise<A2aServiceTokenRow> {
  const [row] = await db
    .insert(a2aServiceToken)
    .values({ ...values, id: randomUUID() })
    .returning();
  if (!row) throw new A2aError("a2a_internal_error", { status: 500 });
  return row;
}

export async function markServiceTokenUsed(id: string): Promise<void> {
  await db.update(a2aServiceToken).set({ lastUsedAt: new Date() }).where(eq(a2aServiceToken.id, id));
}

export async function revokeServiceToken(id: string, expectedRevision: number): Promise<boolean> {
  const result = await db
    .update(a2aServiceToken)
    .set({ revokedAt: new Date(), revision: expectedRevision + 1, updatedAt: new Date() })
    .where(and(eq(a2aServiceToken.id, id), eq(a2aServiceToken.revision, expectedRevision)));
  return (result.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Agent connections (§10.3)
// ---------------------------------------------------------------------------

export async function insertAgentConnection(tx: Transaction, input: NewA2aAgentConnection): Promise<A2aAgentConnectionRow> {
  const [row] = await tx.insert(a2aAgentConnection).values(input).onConflictDoNothing({
    target: [a2aAgentConnection.userId, a2aAgentConnection.cardUrlHash],
    where: isNull(a2aAgentConnection.deletedAt),
  }).returning();
  if (!row) throw new A2aError("a2a_connection_already_exists", { status: 409 });
  return row;
}

export async function listAgentConnections(userId: string): Promise<A2aAgentConnectionRow[]> {
  return db
    .select()
    .from(a2aAgentConnection)
    .where(and(eq(a2aAgentConnection.userId, userId), isNull(a2aAgentConnection.deletedAt)))
    .orderBy(asc(a2aAgentConnection.createdAt));
}

export async function getAgentConnection(
  userId: string,
  connectionId: string,
): Promise<A2aAgentConnectionRow> {
  const [row] = await db
    .select()
    .from(a2aAgentConnection)
    .where(
      and(
        eq(a2aAgentConnection.id, connectionId),
        eq(a2aAgentConnection.userId, userId),
        isNull(a2aAgentConnection.deletedAt),
      ),
    )
    .limit(1);
  if (!row) throw new A2aError("a2a_connection_not_found", { status: 404 });
  return row;
}

export async function getAgentConnectionById(connectionId: string): Promise<A2aAgentConnectionRow | undefined> {
  return (
    await db
      .select()
      .from(a2aAgentConnection)
      .where(and(eq(a2aAgentConnection.id, connectionId), isNull(a2aAgentConnection.deletedAt)))
      .limit(1)
  )[0];
}

export async function updateAgentConnectionCas(
  row: A2aAgentConnectionRow,
  patch: Partial<typeof a2aAgentConnection.$inferInsert>,
  options: { incrementConfiguration?: boolean; incrementCard?: boolean; incrementAuth?: boolean } = {},
  tx?: Transaction,
): Promise<A2aAgentConnectionRow> {
  const save = async (tx: Transaction) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.id}, 0))`);
    const [current] = await tx
      .select()
      .from(a2aAgentConnection)
      .where(eq(a2aAgentConnection.id, row.id))
      .limit(1)
      .for("update");
    if (
      !current ||
      current.deletedAt ||
      current.userId !== row.userId ||
      current.configurationRevision !== row.configurationRevision ||
      current.cardRevision !== row.cardRevision ||
      current.authRevision !== row.authRevision
    ) {
      return null;
    }
    const [saved] = await tx
      .update(a2aAgentConnection)
      .set({
        ...patch,
        configurationRevision: current.configurationRevision + (options.incrementConfiguration ? 1 : 0),
        cardRevision: current.cardRevision + (options.incrementCard ? 1 : 0),
        authRevision: current.authRevision + (options.incrementAuth ? 1 : 0),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(a2aAgentConnection.id, row.id),
          eq(a2aAgentConnection.configurationRevision, current.configurationRevision),
          isNull(a2aAgentConnection.deletedAt),
        ),
      )
      .returning();
    return saved ?? null;
  };
  const updated = await (tx ? save(tx) : db.transaction(save));
  if (!updated) throw new A2aError("a2a_connection_not_found", { status: 409 });
  return updated;
}

export async function softDeleteAgentConnection(row: A2aAgentConnectionRow): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.id}, 0))`);
    const [current] = await tx
      .select()
      .from(a2aAgentConnection)
      .where(eq(a2aAgentConnection.id, row.id))
      .limit(1)
      .for("update");
    if (
      !current ||
      current.deletedAt ||
      current.userId !== row.userId ||
      current.configurationRevision !== row.configurationRevision
    ) {
      throw new A2aError("a2a_connection_not_found", { status: 409 });
    }
    await tx
      .update(a2aAgentConnection)
      .set({
        enabled: false,
        status: "revoked",
        encryptedCredentialEnvelope: null,
        credentialKid: null,
        authFingerprint: randomBytes(32).toString("hex"),
        revokedAt: new Date(),
        deletedAt: current.source === "custom" ? new Date() : null,
        configurationRevision: current.configurationRevision + 1,
        updatedAt: new Date(),
      })
      .where(eq(a2aAgentConnection.id, row.id));
    await tx
      .update(a2aAgentSkill)
      .set({ permission: "blocked", enabled: false, updatedAt: new Date() })
      .where(eq(a2aAgentSkill.connectionId, row.id));
  });
}

// ---------------------------------------------------------------------------
// Interfaces / card versions / skills
// ---------------------------------------------------------------------------

export async function replaceAgentInterfaces(tx: Transaction, input: {
  connectionId: string;
  cardRevision: number;
  interfaces: {
    ordinal: number;
    binding: A2aBinding;
    url: string;
    origin: string;
    pathHash: string;
    protocolVersion: string;
    tenant: string | null;
    extensionMetadata: Record<string, unknown>;
    interfaceFingerprint: string;
    supportedByArcher: boolean;
    selected: boolean;
  }[];
}): Promise<void> {
  await tx.delete(a2aAgentInterface).where(eq(a2aAgentInterface.connectionId, input.connectionId));
  if (input.interfaces.length > 0) {
    await tx.insert(a2aAgentInterface).values(input.interfaces.map((iface) => ({
      ...iface,
      connectionId: input.connectionId,
      cardRevision: input.cardRevision,
    })));
  }
}

export async function listAgentInterfaces(connectionId: string): Promise<A2aAgentInterfaceRow[]> {
  return db
    .select()
    .from(a2aAgentInterface)
    .where(eq(a2aAgentInterface.connectionId, connectionId))
    .orderBy(asc(a2aAgentInterface.ordinal));
}

export async function insertAgentCardVersion(
  tx: Transaction,
  values: Omit<typeof a2aAgentCardVersion.$inferInsert, "id" | "createdAt">,
): Promise<void> {
  await tx.insert(a2aAgentCardVersion).values(values);
}

export async function listAgentCardVersions(connectionId: string): Promise<A2aAgentCardVersionRow[]> {
  return db
    .select()
    .from(a2aAgentCardVersion)
    .where(eq(a2aAgentCardVersion.connectionId, connectionId))
    .orderBy(descCreated());
}

function descCreated() {
  return sql`${a2aAgentCardVersion.createdAt} desc`;
}

export async function replaceAgentSkills(tx: Transaction, input: {
  connectionId: string;
  cardRevision: number;
  fetchedAt: Date;
  skills: {
    skillId: string;
    modelToolName: string;
    manifestJson: Record<string, unknown>;
    name: string;
    description: string;
    tags: string[];
    examples: string[];
    inputModes: string[];
    outputModes: string[];
    securityRequirements: Record<string, unknown>;
    extensionMetadata: Record<string, unknown>;
    identityFingerprint: string;
    manifestFingerprint: string;
    modeFingerprint: string;
    securityFingerprint: string;
    extensionFingerprint: string;
    aggregateFingerprint: string;
    policyRevision: string;
    risk: "public_read_context" | "private_read_context" | "external_action_possible" | "blocked";
  }[];
}): Promise<void> {
  const { connectionId, cardRevision, fetchedAt, skills } = input;
  const prior = await tx.select({ id: a2aAgentSkill.skillId, firstSeenAt: a2aAgentSkill.firstSeenAt })
    .from(a2aAgentSkill).where(eq(a2aAgentSkill.connectionId, connectionId));
  const firstSeenById = new Map(prior.map((skill) => [skill.id, skill.firstSeenAt]));
  const ids = skills.map((skill) => skill.skillId);
  await tx.update(a2aAgentSkill)
    .set({
      driftStatus: "removed", permission: "blocked", enabled: false,
      approvedFingerprint: null, approvalRevision: null, allowedDataScopes: [],
      removedAt: fetchedAt, updatedAt: fetchedAt,
    })
    .where(and(eq(a2aAgentSkill.connectionId, connectionId), isNull(a2aAgentSkill.removedAt),
      ids.length > 0 ? sql`${a2aAgentSkill.skillId} not in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})` : undefined));
  if (skills.length === 0) return;
  // A new card may change the interface or security requirements of a
  // textually identical skill. An approval never transfers to a new revision.
  const rows = skills.map((skill) => ({
    ...skill,
    connectionId,
    cardRevision,
    driftStatus: firstSeenById.has(skill.skillId) ? ("changed" as const) : ("unreviewed" as const),
    firstSeenAt: firstSeenById.get(skill.skillId) ?? fetchedAt,
    lastSeenAt: fetchedAt,
    updatedAt: fetchedAt,
  }));
  const excluded = (column: string) => sql.raw(`excluded.${column}`);
  await tx.insert(a2aAgentSkill).values(rows).onConflictDoUpdate({
    target: [a2aAgentSkill.connectionId, a2aAgentSkill.skillId],
    set: {
      cardRevision: excluded("card_revision"),
      modelToolName: excluded("model_tool_name"),
      manifestJson: excluded("manifest_json"),
      name: excluded("name"),
      description: excluded("description"),
      tags: excluded("tags"),
      examples: excluded("examples"),
      inputModes: excluded("input_modes"),
      outputModes: excluded("output_modes"),
      securityRequirements: excluded("security_requirements"),
      extensionMetadata: excluded("extension_metadata"),
      identityFingerprint: excluded("identity_fingerprint"),
      manifestFingerprint: excluded("manifest_fingerprint"),
      modeFingerprint: excluded("mode_fingerprint"),
      securityFingerprint: excluded("security_fingerprint"),
      extensionFingerprint: excluded("extension_fingerprint"),
      aggregateFingerprint: excluded("aggregate_fingerprint"),
      approvedFingerprint: null,
      approvalRevision: null,
      driftStatus: excluded("drift_status"),
      permission: "blocked",
      risk: excluded("risk"),
      allowedDataScopes: [],
      enabled: false,
      policyReason: null,
      policyRevision: excluded("policy_revision"),
      lastSeenAt: excluded("last_seen_at"),
      removedAt: null,
      reviewedAt: null,
      reviewerUserId: null,
      updatedAt: excluded("updated_at"),
    },
  });
}

export async function listAgentSkills(connectionId: string): Promise<A2aAgentSkillRow[]> {
  return db
    .select()
    .from(a2aAgentSkill)
    .where(eq(a2aAgentSkill.connectionId, connectionId))
    .orderBy(asc(a2aAgentSkill.skillId));
}

export async function getAgentSkill(connectionId: string, skillId: string): Promise<A2aAgentSkillRow> {
  const [row] = await db
    .select()
    .from(a2aAgentSkill)
    .where(and(eq(a2aAgentSkill.connectionId, connectionId), eq(a2aAgentSkill.skillId, skillId)))
    .limit(1);
  if (!row) throw new A2aError("a2a_connection_not_found", { status: 404 });
  return row;
}

export async function updateAgentSkillPolicyCas(
  connection: A2aAgentConnectionRow,
  input: {
    skillId: string;
    expectedConfigurationRevision: number;
    expectedCardRevision: number;
    expectedDiscoveredFingerprint: string;
    permission: "blocked" | "allow_delegate";
    enabled: boolean;
    allowedDataScopes: string[];
    reviewerUserId: string;
    policyRevision: string;
  },
): Promise<A2aAgentSkillRow> {
  const updated = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${connection.id}, 0))`);
    const [currentConnection] = await tx
      .select({
        configurationRevision: a2aAgentConnection.configurationRevision,
        cardRevision: a2aAgentConnection.cardRevision,
        trustStatus: a2aAgentConnection.trustStatus,
        deletedAt: a2aAgentConnection.deletedAt,
      })
      .from(a2aAgentConnection)
      .where(eq(a2aAgentConnection.id, connection.id))
      .limit(1);
    if (
      !currentConnection ||
      currentConnection.deletedAt ||
      currentConnection.configurationRevision !== input.expectedConfigurationRevision ||
      currentConnection.cardRevision !== input.expectedCardRevision
    ) {
      throw new A2aError("a2a_connection_not_found", { status: 409 });
    }
    const [skill] = await tx
      .select()
      .from(a2aAgentSkill)
      .where(
        and(eq(a2aAgentSkill.connectionId, connection.id), eq(a2aAgentSkill.skillId, input.skillId)),
      )
      .limit(1)
      .for("update");
    if (!skill) throw new A2aError("a2a_connection_not_found", { status: 404 });
    if (skill.removedAt || skill.cardRevision !== input.expectedCardRevision ||
        currentConnection.trustStatus === "verification_failed" ||
        skill.aggregateFingerprint !== input.expectedDiscoveredFingerprint) {
      throw new A2aError("a2a_skill_policy_denied", { status: 409 });
    }
    const [updatedSkill] = await tx
      .update(a2aAgentSkill)
      .set({
        permission: input.permission,
        enabled: input.enabled,
        allowedDataScopes: input.allowedDataScopes,
        approvedFingerprint: input.permission === "allow_delegate" ? skill.aggregateFingerprint : null,
        approvalRevision: input.permission === "allow_delegate" ? (skill.approvalRevision ?? 0) + 1 : null,
        reviewerUserId: input.reviewerUserId,
        reviewedAt: new Date(),
        driftStatus: "approved",
        policyRevision: input.policyRevision,
        updatedAt: new Date(),
      })
      .where(eq(a2aAgentSkill.id, skill.id))
      .returning();
    return updatedSkill ?? null;
  });
  if (!updated) throw new A2aError("a2a_skill_policy_denied", { status: 409 });
  return updated;
}
