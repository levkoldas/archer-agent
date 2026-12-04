import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.js";
import { agentRun } from "./core.js";

const uuidv7 = (name: string) => uuid(name).default(sql`uuidv7()`);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

// ---------------------------------------------------------------------------
// A2A enums (one canonical literal list per domain; service Zod schemas are
// derived from these via shared constants in packages/a2a).
// ---------------------------------------------------------------------------
const a2aPrincipalKindEnum = pgEnum("a2a_principal_kind", ["oidc_subject", "service_token", "internal_user"]);
const a2aPrincipalStatusEnum = pgEnum("a2a_principal_status", ["active", "disabled", "revoked"]);
const a2aConnectionSourceEnum = pgEnum("a2a_connection_source", ["catalog", "custom"]);
const a2aBindingEnum = pgEnum("a2a_binding", ["http_json", "jsonrpc", "grpc"]);
const a2aConnectionAuthTypeEnum = pgEnum("a2a_connection_auth_type", [
  "none",
  "bearer",
  "api_key_header",
  "oauth2",
]);
const a2aConnectionStatusEnum = pgEnum("a2a_connection_status", [
  "pending",
  "verifying",
  "connected",
  "auth_required",
  "needs_review",
  "unhealthy",
  "revoked",
  "error",
]);
const a2aTrustStatusEnum = pgEnum("a2a_trust_status", [
  "unsigned",
  "verified",
  "verification_failed",
  "key_unavailable",
  "revoked",
]);
const a2aSkillPermissionEnum = pgEnum("a2a_skill_permission", ["blocked", "allow_delegate"]);
const a2aSkillRiskEnum = pgEnum("a2a_skill_risk", [
  "public_read_context",
  "private_read_context",
  "external_action_possible",
  "blocked",
]);
const a2aSkillDriftStatusEnum = pgEnum("a2a_skill_drift_status", [
  "unreviewed",
  "approved",
  "changed",
  "removed",
]);
const a2aTaskDirectionEnum = pgEnum("a2a_task_direction", ["inbound", "outbound"]);
const a2aTaskStateEnum = pgEnum("a2a_task_state", [
  "submitted",
  "working",
  "completed",
  "failed",
  "canceled",
  "input_required",
  "rejected",
  "auth_required",
]);
const a2aTaskEventTypeEnum = pgEnum("a2a_task_event_type", [
  "task_created",
  "status_update",
  "artifact_update",
  "message",
  "cancel_requested",
  "push_config_changed",
]);
const a2aPushConfigStatusEnum = pgEnum("a2a_push_config_status", [
  "pending_verification",
  "active",
  "disabled",
  "deleted",
]);
const a2aPushDeliveryStatusEnum = pgEnum("a2a_push_delivery_status", [
  "pending",
  "delivering",
  "delivered",
  "retrying",
  "failed",
  "dead_lettered",
]);
const a2aRotationStatusEnum = pgEnum("a2a_rotation_status", [
  "pending",
  "activated",
  "failed",
  "expired",
  "revoked",
]);
const oauthClientIdentityProtocolEnum = pgEnum("oauth_client_identity_protocol", ["mcp", "a2a"]);
const oauthClientIdentityStatusEnum = pgEnum("oauth_client_identity_status", [
  "configured",
  "registered",
  "rejected",
  "retired",
]);

// ---------------------------------------------------------------------------
// a2a_principals (§10.1): stable external A2A caller identity.
// ---------------------------------------------------------------------------
export const a2aPrincipal = pgTable(
  "a2a_principals",
  {
    id: uuidv7("id").primaryKey(),
    kind: a2aPrincipalKindEnum("kind").notNull(),
    // Normalized issuer origin/URL for OIDC; a sentinel value is used for
    // non-OIDC kinds so the unique tuple is never NULL.
    issuer: text("issuer"),
    subject: text("subject").notNull(),
    tenantId: text("tenant_id").notNull(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    status: a2aPrincipalStatusEnum("status").notNull().default("active"),
    scopePolicy: jsonb("scope_policy").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    revision: bigint("revision", { mode: "number" }).notNull().default(1),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("a2a_principal_identity_unique").on(table.kind, table.issuer, table.subject, table.tenantId),
    index("a2a_principal_tenant_status_idx").on(table.tenantId, table.status),
  ],
);

// ---------------------------------------------------------------------------
// a2a_service_tokens (§9.3): machine API tokens; only keyed digests persist.
// ---------------------------------------------------------------------------
export const a2aServiceToken = pgTable(
  "a2a_service_tokens",
  {
    id: uuidv7("id").primaryKey(),
    // Public lookup id: an independently random encoded value used in the
    // token prefix (archer_a2a_<public-id>_<secret>).
    publicId: text("public_id").notNull(),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => a2aPrincipal.id, { onDelete: "cascade" }),
    tokenPrefix: text("token_prefix").notNull(),
    secretDigest: text("secret_digest").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    description: text("description").notNull(),
    revision: bigint("revision", { mode: "number" }).notNull().default(1),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("a2a_service_token_public_id_unique").on(table.publicId),
    index("a2a_service_token_principal_idx").on(table.principalId),
  ],
);

// ---------------------------------------------------------------------------
// a2a_agent_connections (§10.3): outbound remote-agent connections.
// ---------------------------------------------------------------------------
export const a2aAgentConnection = pgTable(
  "a2a_agent_connections",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    source: a2aConnectionSourceEnum("source").notNull(),
    catalogKey: text("catalog_key"),
    label: text("label").notNull(),
    cardUrl: text("card_url").notNull(),
    cardUrlHash: text("card_url_hash").notNull(),
    cardOrigin: text("card_origin").notNull(),
    cardPathHash: text("card_path_hash").notNull(),
    selectedBinding: a2aBindingEnum("selected_binding"),
    selectedInterfaceUrl: text("selected_interface_url"),
    selectedInterfaceOrigin: text("selected_interface_origin"),
    selectedInterfacePathHash: text("selected_interface_path_hash"),
    selectedProtocolVersion: text("selected_protocol_version"),
    selectedTenant: text("selected_tenant"),
    authType: a2aConnectionAuthTypeEnum("auth_type").notNull().default("none"),
    authConfig: jsonb("auth_config").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    encryptedCredentialEnvelope: text("encrypted_credential_envelope"),
    credentialKid: text("credential_kid"),
    authFingerprint: text("auth_fingerprint").notNull(),
    configurationRevision: bigint("configuration_revision", { mode: "number" }).notNull().default(1),
    cardRevision: bigint("card_revision", { mode: "number" }).notNull().default(1),
    authRevision: bigint("auth_revision", { mode: "number" }).notNull().default(1),
    enabled: boolean("enabled").notNull().default(false),
    status: a2aConnectionStatusEnum("status").notNull().default("pending"),
    publicCardFingerprint: text("public_card_fingerprint"),
    extendedCardFingerprint: text("extended_card_fingerprint"),
    trustStatus: a2aTrustStatusEnum("trust_status").notNull().default("unsigned"),
    signatureMetadata: jsonb("signature_metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    capabilityMetadata: jsonb("capability_metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    securityMetadata: jsonb("security_metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastHealthyAt: timestamp("last_healthy_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    credentialExpiresAt: timestamp("credential_expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("a2a_connection_user_catalog_unique").on(table.userId, table.catalogKey),
    uniqueIndex("a2a_connection_user_card_unique")
      .on(table.userId, table.cardUrlHash)
      .where(sql`${table.deletedAt} is null`),
    index("a2a_connection_status_idx").on(table.status, table.updatedAt),
    index("a2a_connection_card_check_idx").on(table.lastTestedAt.asc().nullsFirst(), table.id)
      .where(sql`${table.userId} is not null and ${table.deletedAt} is null and ${table.revokedAt} is null
        and (${table.enabled} or ${table.status} = 'pending')`),
  ],
);

// ---------------------------------------------------------------------------
// a2a_agent_interfaces (§10.4): every interface in the card, in order.
// ---------------------------------------------------------------------------
export const a2aAgentInterface = pgTable(
  "a2a_agent_interfaces",
  {
    id: uuidv7("id").primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => a2aAgentConnection.id, { onDelete: "cascade" }),
    cardRevision: bigint("card_revision", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    binding: a2aBindingEnum("binding").notNull(),
    url: text("url").notNull(),
    origin: text("origin").notNull(),
    pathHash: text("path_hash").notNull(),
    protocolVersion: text("protocol_version").notNull(),
    tenant: text("tenant"),
    extensionMetadata: jsonb("extension_metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    interfaceFingerprint: text("interface_fingerprint").notNull(),
    supportedByArcher: boolean("supported_by_archer").notNull().default(false),
    selected: boolean("selected").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("a2a_agent_interface_ordinal_unique").on(table.connectionId, table.cardRevision, table.ordinal),
    uniqueIndex("a2a_agent_interface_fingerprint_unique").on(
      table.connectionId,
      table.cardRevision,
      table.interfaceFingerprint,
    ),
  ],
);

// ---------------------------------------------------------------------------
// a2a_agent_card_versions (§10.5): immutable card history.
// ---------------------------------------------------------------------------
export const a2aAgentCardVersion = pgTable(
  "a2a_agent_card_versions",
  {
    id: uuidv7("id").primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => a2aAgentConnection.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // public | extended
    revision: bigint("revision", { mode: "number" }).notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    etag: text("etag"),
    lastModified: text("last_modified"),
    canonicalCardJson: jsonb("canonical_card_json").$type<Record<string, unknown>>().notNull(),
    canonicalFingerprint: text("canonical_fingerprint").notNull(),
    identityFingerprint: text("identity_fingerprint").notNull(),
    interfaceSetFingerprint: text("interface_set_fingerprint").notNull(),
    selectedInterfaceFingerprint: text("selected_interface_fingerprint"),
    capabilityFingerprint: text("capability_fingerprint").notNull(),
    securityFingerprint: text("security_fingerprint").notNull(),
    skillFingerprints: jsonb("skill_fingerprints").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    signatureSetFingerprint: text("signature_set_fingerprint").notNull(),
    signatureResult: text("signature_result"), // verified | unsigned | verification_failed | key_unavailable
    verifiedSignerKids: jsonb("verified_signer_kids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    keySourceIdentity: text("key_source_identity"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    fetchCorrelationId: text("fetch_correlation_id"),
    redactedDiagnostics: jsonb("redacted_diagnostics").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("a2a_agent_card_revision_unique").on(table.connectionId, table.kind, table.revision),
    index("a2a_agent_card_connection_idx").on(table.connectionId, table.supersededAt),
  ],
);

// ---------------------------------------------------------------------------
// a2a_agent_skills (§10.6): exact normalized skill declarations + approvals.
// ---------------------------------------------------------------------------
export const a2aAgentSkill = pgTable(
  "a2a_agent_skills",
  {
    id: uuidv7("id").primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => a2aAgentConnection.id, { onDelete: "cascade" }),
    cardRevision: bigint("card_revision", { mode: "number" }).notNull(),
    skillId: text("skill_id").notNull(),
    modelToolName: text("model_tool_name").notNull(),
    manifestJson: jsonb("manifest_json").$type<Record<string, unknown>>().notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    tags: jsonb("tags").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    examples: jsonb("examples").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    inputModes: jsonb("input_modes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    outputModes: jsonb("output_modes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    securityRequirements: jsonb("security_requirements").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    extensionMetadata: jsonb("extension_metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    identityFingerprint: text("identity_fingerprint").notNull(),
    manifestFingerprint: text("manifest_fingerprint").notNull(),
    modeFingerprint: text("mode_fingerprint").notNull(),
    securityFingerprint: text("security_fingerprint").notNull(),
    extensionFingerprint: text("extension_fingerprint").notNull(),
    aggregateFingerprint: text("aggregate_fingerprint").notNull(),
    approvedFingerprint: text("approved_fingerprint"),
    approvalRevision: bigint("approval_revision", { mode: "number" }),
    reviewerUserId: uuid("reviewer_user_id").references(() => user.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    permission: a2aSkillPermissionEnum("permission").notNull().default("blocked"),
    risk: a2aSkillRiskEnum("risk").notNull().default("blocked"),
    allowedDataScopes: jsonb("allowed_data_scopes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    policyReason: text("policy_reason"),
    policyRevision: text("policy_revision").notNull(),
    driftStatus: a2aSkillDriftStatusEnum("drift_status").notNull().default("unreviewed"),
    enabled: boolean("enabled").notNull().default(false),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("a2a_agent_skill_id_unique").on(table.connectionId, table.skillId),
    index("a2a_agent_skill_runtime_idx").on(table.connectionId, table.permission, table.driftStatus, table.enabled),
  ],
);

// ---------------------------------------------------------------------------
// a2a_tasks (§10.7): one durable table for inbound and outbound tasks.
// ---------------------------------------------------------------------------
export const a2aTask = pgTable(
  "a2a_tasks",
  {
    id: uuidv7("id").primaryKey(),
    direction: a2aTaskDirectionEnum("direction").notNull(),
    principalId: uuid("principal_id").references(() => a2aPrincipal.id, { onDelete: "set null" }),
    tenantId: text("tenant_id").notNull(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    connectionId: uuid("connection_id").references(() => a2aAgentConnection.id, { onDelete: "set null" }),
    localTaskId: text("local_task_id").notNull(),
    remoteTaskId: text("remote_task_id"),
    contextId: text("context_id").notNull(),
    initialMessageId: text("initial_message_id").notNull(),
    idempotencyKeyHash: text("idempotency_key_hash"),
    skillId: text("skill_id"),
    state: a2aTaskStateEnum("state").notNull().default("submitted"),
    stateRevision: bigint("state_revision", { mode: "number" }).notNull().default(1),
    eventSequence: bigint("event_sequence", { mode: "number" }).notNull().default(0),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    conversationId: uuid("conversation_id"),
    agentRunId: uuid("agent_run_id"),
    acceptedOutputModes: jsonb("accepted_output_modes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    historyLength: integer("history_length"),
    requestMetadata: jsonb("request_metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    delegationDepth: integer("delegation_depth").notNull().default(0),
    failureCode: text("failure_code"),
    failureDetail: text("failure_detail"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    interruptedAt: timestamp("interrupted_at", { withTimezone: true }),
    terminalAt: timestamp("terminal_at", { withTimezone: true }),
    updatedAt: updatedAt(),
    retentionExpiresAt: timestamp("retention_expires_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("a2a_task_inbound_message_unique").on(table.principalId, table.tenantId, table.initialMessageId),
    uniqueIndex("a2a_task_idempotency_unique").on(table.principalId, table.tenantId, table.idempotencyKeyHash),
    uniqueIndex("a2a_task_outbound_remote_unique").on(table.connectionId, table.remoteTaskId),
    index("a2a_task_principal_updated_idx").on(table.principalId, table.tenantId, table.updatedAt, table.id),
    index("a2a_task_user_updated_idx").on(table.userId, table.updatedAt, table.id)
      .where(sql`${table.userId} is not null`),
    index("a2a_task_connection_state_idx").on(table.connectionId, table.state, table.updatedAt),
    index("a2a_task_lease_idx").on(table.state, table.leaseExpiresAt),
    index("a2a_task_retention_idx").on(table.retentionExpiresAt),
  ],
);

// ---------------------------------------------------------------------------
// a2a_task_messages (§10.8): immutable normalized messages.
// ---------------------------------------------------------------------------
export const a2aTaskMessage = pgTable(
  "a2a_task_messages",
  {
    id: uuidv7("id").primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => a2aTask.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    contextId: text("context_id").notNull(),
    role: text("role").notNull(), // user | agent | system
    direction: a2aTaskDirectionEnum("direction").notNull(),
    ordinal: bigint("ordinal", { mode: "number" }).notNull(),
    partsJson: jsonb("parts_json").$type<unknown[]>().notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    canonicalHash: text("canonical_hash").notNull(),
    byteCount: integer("byte_count").notNull(),
    provenance: jsonb("provenance").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("a2a_task_message_id_unique").on(table.taskId, table.messageId),
    uniqueIndex("a2a_task_message_ordinal_unique").on(table.taskId, table.ordinal),
  ],
);

// ---------------------------------------------------------------------------
// a2a_task_events (§10.9): append-only durable event log.
// ---------------------------------------------------------------------------
export const a2aTaskEvent = pgTable(
  "a2a_task_events",
  {
    id: uuidv7("id").primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => a2aTask.id, { onDelete: "cascade" }),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    eventType: a2aTaskEventTypeEnum("event_type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    stateAfter: a2aTaskStateEnum("state_after"),
    payloadHash: text("payload_hash").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("a2a_task_event_sequence_unique").on(table.taskId, table.sequence),
    index("a2a_task_event_created_idx").on(table.taskId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// a2a_artifacts (§10.10): artifact identity and current assembly state.
// ---------------------------------------------------------------------------
export const a2aArtifact = pgTable(
  "a2a_artifacts",
  {
    id: uuidv7("id").primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => a2aTask.id, { onDelete: "cascade" }),
    artifactId: text("artifact_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    ordinal: bigint("ordinal", { mode: "number" }).notNull(),
    partsJson: jsonb("parts_json").$type<unknown[]>().notNull(),
    append: boolean("append").notNull().default(false),
    lastChunk: boolean("last_chunk").notNull().default(false),
    contentHash: text("content_hash").notNull(),
    byteCount: integer("byte_count").notNull(),
    provenance: jsonb("provenance").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("a2a_artifact_id_unique").on(table.taskId, table.artifactId),
  ],
);

// ---------------------------------------------------------------------------
// a2a_push_configs (§10.11).
// ---------------------------------------------------------------------------
export const a2aPushConfig = pgTable(
  "a2a_push_configs",
  {
    id: uuidv7("id").primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => a2aTask.id, { onDelete: "cascade" }),
    principalId: uuid("principal_id").references(() => a2aPrincipal.id, { onDelete: "set null" }),
    tenantId: text("tenant_id").notNull(),
    configId: text("config_id").notNull(),
    callbackUrl: text("callback_url").notNull(),
    callbackUrlHash: text("callback_url_hash").notNull(),
    callbackOriginHash: text("callback_origin_hash").notNull(),
    status: a2aPushConfigStatusEnum("status").notNull().default("pending_verification"),
    authType: text("auth_type").notNull().default("none"),
    encryptedCallbackEnvelope: text("encrypted_callback_envelope"),
    authFingerprint: text("auth_fingerprint"),
    verificationChallengeHash: text("verification_challenge_hash"),
    verificationChallengeExpiresAt: timestamp("verification_challenge_expires_at", { withTimezone: true }),
    configurationRevision: bigint("configuration_revision", { mode: "number" }).notNull().default(1),
    createdAt: createdAt(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("a2a_push_config_id_unique").on(table.taskId, table.configId),
    uniqueIndex("a2a_push_config_active_callback_unique")
      .on(table.taskId, table.callbackUrlHash)
      .where(sql`${table.deletedAt} is null`),
    index("a2a_push_config_status_idx").on(table.status, table.updatedAt),
  ],
);

// ---------------------------------------------------------------------------
// a2a_push_deliveries (§10.12).
// ---------------------------------------------------------------------------
export const a2aPushDelivery = pgTable(
  "a2a_push_deliveries",
  {
    id: uuidv7("id").primaryKey(),
    pushConfigId: uuid("push_config_id")
      .notNull()
      .references(() => a2aPushConfig.id, { onDelete: "cascade" }),
    taskEventSequence: bigint("task_event_sequence", { mode: "number" }).notNull(),
    payloadHash: text("payload_hash").notNull(),
    attempt: integer("attempt").notNull(),
    status: a2aPushDeliveryStatusEnum("status").notNull().default("pending"),
    idempotencyKey: text("idempotency_key").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    responseStatus: integer("response_status"),
    responseFingerprint: text("response_fingerprint"),
    retryable: boolean("retryable").notNull().default(true),
    terminalError: text("terminal_error"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("a2a_push_delivery_logical_unique").on(table.pushConfigId, table.taskEventSequence),
    uniqueIndex("a2a_push_delivery_attempt_unique").on(table.pushConfigId, table.taskEventSequence, table.attempt),
    index("a2a_push_delivery_due_idx").on(table.status, table.nextAttemptAt),
  ],
);

// ---------------------------------------------------------------------------
// agent_run_a2a_connections (§10.13): forensic snapshot per Archer run.
// ---------------------------------------------------------------------------
export const agentRunA2aConnection = pgTable(
  "agent_run_a2a_connections",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRun.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id").notNull(),
    source: text("source").notNull(),
    catalogIdentity: text("catalog_identity"),
    configurationRevisionSnapshot: bigint("configuration_revision_snapshot", { mode: "number" }).notNull(),
    cardRevisionSnapshot: bigint("card_revision_snapshot", { mode: "number" }).notNull(),
    authRevisionSnapshot: bigint("auth_revision_snapshot", { mode: "number" }).notNull(),
    cardFingerprintSnapshot: text("card_fingerprint_snapshot").notNull(),
    interfaceFingerprintSnapshot: text("interface_fingerprint_snapshot").notNull(),
    selectedBindingSnapshot: text("selected_binding_snapshot").notNull(),
    selectedProtocolVersionSnapshot: text("selected_protocol_version_snapshot").notNull(),
    approvedSkillIdsSnapshot: jsonb("approved_skill_ids_snapshot").$type<string[]>().notNull(),
    approvedSkillFingerprintsSnapshot: jsonb("approved_skill_fingerprints_snapshot").$type<Record<string, string>>().notNull(),
    allowedDataScopePolicySnapshot: jsonb("allowed_data_scope_policy_snapshot").$type<string[]>().notNull(),
    delegationDepthBudgetSnapshot: integer("delegation_depth_budget_snapshot").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.connectionId] }),
    index("agent_run_a2a_connection_source_idx").on(table.connectionId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// remote_credential_rotations (§10.14): staged credential swaps for MCP/A2A.
// ---------------------------------------------------------------------------
export const remoteCredentialRotation = pgTable(
  "remote_credential_rotations",
  {
    id: uuidv7("id").primaryKey(),
    protocol: text("protocol").notNull(), // mcp | a2a
    connectionId: uuid("connection_id").notNull(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    expectedConfigurationRevision: bigint("expected_configuration_revision", { mode: "number" }).notNull(),
    expectedAuthRevision: bigint("expected_auth_revision", { mode: "number" }),
    issuer: text("issuer"),
    resource: text("resource"),
    scopes: jsonb("scopes").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    clientIdentity: text("client_identity"),
    stateHash: text("state_hash"),
    encryptedTemporaryState: text("encrypted_temporary_state"),
    status: a2aRotationStatusEnum("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    failureCode: text("failure_code"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("a2a_rotation_connection_idx").on(table.connectionId, table.status, table.expiresAt)],
);

// ---------------------------------------------------------------------------
// oauth_client_identities (§10.14): reusable OAuth client registration.
// ---------------------------------------------------------------------------
export const oauthClientIdentity = pgTable(
  "oauth_client_identities",
  {
    id: uuidv7("id").primaryKey(),
    protocol: oauthClientIdentityProtocolEnum("protocol").notNull(),
    issuer: text("issuer").notNull(),
    resource: text("resource").notNull(),
    archerOrigin: text("archer_origin").notNull(),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method").notNull(),
    status: oauthClientIdentityStatusEnum("status").notNull().default("configured"),
    clientId: text("client_id").notNull(),
    encryptedClientSecret: text("encrypted_client_secret"),
    encryptedRegistrationAccessToken: text("encrypted_registration_access_token"),
    registrationEndpoint: text("registration_endpoint"),
    registrationIdentityRevision: bigint("registration_identity_revision", { mode: "number" }).notNull().default(1),
    metadataDocumentUrl: text("metadata_document_url"),
    source: text("source").notNull(), // configured | pre_registered | dcr
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("oauth_client_identity_unique").on(
      table.protocol,
      table.issuer,
      table.resource,
      table.archerOrigin,
      table.tokenEndpointAuthMethod,
    ),
    index("oauth_client_identity_issuer_idx").on(table.protocol, table.issuer),
  ],
);

// Export enum definitions so Drizzle Kit retains them in generated snapshots.
export {
  a2aBindingEnum,
  a2aConnectionAuthTypeEnum,
  a2aConnectionSourceEnum,
  a2aConnectionStatusEnum,
  a2aPrincipalKindEnum,
  a2aPrincipalStatusEnum,
  a2aPushConfigStatusEnum,
  a2aPushDeliveryStatusEnum,
  a2aRotationStatusEnum,
  a2aSkillDriftStatusEnum,
  a2aSkillPermissionEnum,
  a2aSkillRiskEnum,
  a2aTaskDirectionEnum,
  a2aTaskEventTypeEnum,
  a2aTaskStateEnum,
  a2aTrustStatusEnum,
  oauthClientIdentityProtocolEnum,
  oauthClientIdentityStatusEnum,
};
