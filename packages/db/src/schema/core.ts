import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.js";

const uuidv7 = (name: string) => uuid(name).default(sql`uuidv7()`);
const money = (name: string) => numeric(name, { precision: 20, scale: 8 });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

const connectionStatusEnum = pgEnum("connection_status", [
  "pending",
  "verifying",
  "connected",
  "refresh_required",
  "needs_review",
  "unhealthy",
  "revoked",
  "error",
]);
const messageRoleEnum = pgEnum("message_role", ["user", "assistant", "system_event"]);
const runStatusEnum = pgEnum("run_status", [
  "queued",
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "aborted",
]);
const toolRiskEnum = pgEnum("tool_risk", ["read", "preview", "side_effect", "blocked"]);
const assetClassEnum = pgEnum("asset_class", ["equity", "option", "crypto"]);
const tradeSideEnum = pgEnum("trade_side", ["buy", "sell"]);
const orderTypeEnum = pgEnum("order_type", ["market", "limit", "stop", "stop_limit"]);
const timeInForceEnum = pgEnum("time_in_force", ["day", "gtc"]);
const tradeStatusEnum = pgEnum("trade_status", [
  "draft",
  "previewing",
  "preview_failed",
  "policy_denied",
  "awaiting_approval",
  "approval_denied",
  "approval_expired",
  "approved",
  "executing",
  "submission_unknown",
  "submitted",
  "rejected",
  "cancel_pending",
  "canceled",
  "reconciliation_required",
  "completed",
]);
const approvalStatusEnum = pgEnum("approval_status", ["pending", "approved", "denied", "expired"]);
const approvalSourceEnum = pgEnum("approval_source", ["user", "policy"]);
const executionResultEnum = pgEnum("execution_result", ["pending", "accepted", "rejected", "ambiguous", "failed"]);
const tradingModeEnum = pgEnum("trading_mode", ["confirm_all", "autonomous_limited"]);
const automationStatusEnum = pgEnum("automation_status", [
  "draft",
  "active",
  "paused",
  "completed",
  "disabled",
  "error",
]);
const automationRunStatusEnum = pgEnum("automation_run_status", [
  "pending",
  "evaluating",
  "triggered",
  "skipped",
  "failed",
]);
const automationDefinitionTypeEnum = pgEnum("automation_definition_type", [
  "scheduled_order",
  "price_condition",
  "scheduled_chain_action",
  "chain_price_condition",
  "dca_swap",
  "portfolio_rebalance",
  "copy_swap",
  "recurring_vault_deposit",
  "morpho_health_guard",
  "bridge_on_balance",
  "gas_refill",
  "claim_rewards",
]);
const notificationStatusEnum = pgEnum("notification_status", ["unread", "read", "dismissed"]);
const outboxStatusEnum = pgEnum("outbox_status", ["pending", "processing", "processed", "failed", "dead_lettered"]);
const auditActorEnum = pgEnum("audit_actor", ["user", "agent", "worker", "system"]);
const tradeSourceEnum = pgEnum("trade_source", ["chat", "automation", "direct_ui"]);
const toolCallStatusEnum = pgEnum("tool_call_status", ["ok", "error"]);
const mcpConnectionSourceEnum = pgEnum("mcp_connection_source", ["catalog", "custom"]);
const mcpTransportEnum = pgEnum("mcp_transport", ["streamable_http"]);
const mcpAuthTypeEnum = pgEnum("mcp_auth_type", ["none", "bearer", "api_key_header", "oauth2"]);
const mcpConnectionStatusEnum = pgEnum("mcp_connection_status", [
  "pending",
  "verifying",
  "connected",
  "refresh_required",
  "needs_review",
  "unhealthy",
  "revoked",
  "error",
]);
const mcpToolPermissionEnum = pgEnum("mcp_tool_permission", ["blocked", "allow_read"]);
const mcpToolDriftStatusEnum = pgEnum("mcp_tool_drift_status", ["unreviewed", "approved", "changed", "removed"]);

// ---------------------------------------------------------------------------
// user_preferences (§14.4)
// ---------------------------------------------------------------------------
export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  timezone: text("timezone").notNull().default("UTC"),
  currencyDisplay: text("currency_display").notNull().default("USD"),
  appearance: text("appearance").notNull().default("system"),
  reducedMotionOverride: text("reduced_motion_override"),
  layoutPreferences: jsonb("layout_preferences")
    .$type<Record<string, number>>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// robinhood_connections (§14.4)
// ---------------------------------------------------------------------------
export const robinhoodConnection = pgTable(
  "robinhood_connections",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: connectionStatusEnum("status").notNull().default("pending"),
    enabled: boolean("enabled").notNull().default(false),
    encryptedTokenEnvelope: text("encrypted_token_envelope"),
    tokenKid: text("token_kid"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    authFingerprint: text("auth_fingerprint"),
    configurationRevision: integer("configuration_revision").notNull().default(1),
    endpointOrigin: text("endpoint_origin"),
    endpointPathHash: text("endpoint_path_hash"),
    catalogRevision: text("catalog_revision"),
    discoveryFingerprint: text("discovery_fingerprint"),
    serverName: text("server_name"),
    serverVersion: text("server_version"),
    protocolVersion: text("protocol_version"),
    capabilityMetadata: jsonb("capability_metadata").$type<Record<string, unknown>>(),
    connectionMetadata: jsonb("connection_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastDiscoveredAt: timestamp("last_discovered_at", { withTimezone: true }),
    lastHealthyAt: timestamp("last_healthy_at", { withTimezone: true }),
    lastDriftAt: timestamp("last_drift_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastRefreshedAt: timestamp("last_refreshed_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    lastErrorPhase: text("last_error_phase"),
    lastErrorHttpStatus: integer("last_error_http_status"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("robinhood_connection_user_unique").on(table.userId),
    index("robinhood_connection_status_idx").on(table.status),
  ],
);

// ---------------------------------------------------------------------------
// Generic remote MCP connections. Credentials are always held in a versioned
// connection-bound encrypted envelope; authConfig contains public shape only.
// ---------------------------------------------------------------------------
export const mcpConnection = pgTable(
  "mcp_connections",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    source: mcpConnectionSourceEnum("source").notNull(),
    catalogKey: text("catalog_key"),
    label: text("label").notNull(),
    endpointUrl: text("endpoint_url").notNull(),
    endpointUrlHash: text("endpoint_url_hash").notNull(),
    endpointOrigin: text("endpoint_origin").notNull(),
    endpointPathHash: text("endpoint_path_hash").notNull(),
    transport: mcpTransportEnum("transport").notNull().default("streamable_http"),
    authType: mcpAuthTypeEnum("auth_type").notNull(),
    authConfig: jsonb("auth_config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    encryptedCredentialEnvelope: text("encrypted_credential_envelope"),
    credentialKid: text("credential_kid"),
    authFingerprint: text("auth_fingerprint").notNull(),
    catalogRevision: text("catalog_revision").notNull(),
    configurationRevision: integer("configuration_revision").notNull().default(1),
    enabled: boolean("enabled").notNull().default(false),
    status: mcpConnectionStatusEnum("status").notNull().default("pending"),
    discoveryFingerprint: text("discovery_fingerprint"),
    serverName: text("server_name"),
    serverVersion: text("server_version"),
    protocolVersion: text("protocol_version"),
    capabilityMetadata: jsonb("capability_metadata").$type<Record<string, unknown>>(),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastDiscoveredAt: timestamp("last_discovered_at", { withTimezone: true }),
    lastHealthyAt: timestamp("last_healthy_at", { withTimezone: true }),
    lastDriftAt: timestamp("last_drift_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    lastErrorPhase: text("last_error_phase"),
    lastErrorHttpStatus: integer("last_error_http_status"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    credentialUpdatedAt: timestamp("credential_updated_at", { withTimezone: true }),
    // Static/OAuth credential lifecycle metadata (§5.15): expiry and rotation
    // signals so expired credentials are diagnosed proactively, never only
    // after a failed call. Token plaintext never appears here.
    credentialExpiresAt: timestamp("credential_expires_at", { withTimezone: true }),
    credentialLastRotatedAt: timestamp("credential_last_rotated_at", { withTimezone: true }),
    credentialRotationDueAt: timestamp("credential_rotation_due_at", { withTimezone: true }),
    credentialSource: text("credential_source"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("mcp_connection_user_catalog_unique").on(table.userId, table.catalogKey),
    uniqueIndex("mcp_connection_user_endpoint_unique")
      .on(table.userId, table.endpointUrlHash)
      .where(sql`${table.deletedAt} is null`),
    index("mcp_connection_user_enabled_idx").on(table.userId, table.enabled),
    index("mcp_connection_status_idx").on(table.status, table.updatedAt),
  ],
);

export const mcpConnectionTool = pgTable(
  "mcp_connection_tools",
  {
    id: uuidv7("id").primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => mcpConnection.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    modelToolName: text("model_tool_name"),
    description: text("description"),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>().notNull(),
    outputSchema: jsonb("output_schema").$type<Record<string, unknown>>(),
    annotations: jsonb("annotations").$type<Record<string, unknown>>(),
    toolMeta: jsonb("tool_meta").$type<Record<string, unknown>>(),
    // Complete canonical tool manifest (title, icons, execution, _meta and
    // every preserved extension field) plus decomposed semantic fingerprints
    // (§5.3). The approval hash must be reconstructible from persisted data.
    manifestJson: jsonb("manifest_json")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    manifestFingerprint: text("manifest_fingerprint").notNull(),
    inputSchemaFingerprint: text("input_schema_fingerprint").notNull(),
    outputSchemaFingerprint: text("output_schema_fingerprint"),
    annotationFingerprint: text("annotation_fingerprint"),
    extensionFingerprint: text("extension_fingerprint"),
    discoveredFingerprint: text("discovered_fingerprint").notNull(),
    approvedFingerprint: text("approved_fingerprint"),
    permission: mcpToolPermissionEnum("permission").notNull().default("blocked"),
    risk: toolRiskEnum("risk").notNull().default("blocked"),
    enabled: boolean("enabled").notNull().default(false),
    driftStatus: mcpToolDriftStatusEnum("drift_status").notNull().default("unreviewed"),
    policyReason: text("policy_reason"),
    policyRevision: text("policy_revision").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => user.id, { onDelete: "set null" }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("mcp_connection_tool_name_unique").on(table.connectionId, table.toolName),
    index("mcp_connection_tool_permission_idx").on(table.connectionId, table.permission, table.driftStatus),
  ],
);

// ---------------------------------------------------------------------------
// mcp_tool_discovery (runtime discovery records, §10.5)
// ---------------------------------------------------------------------------
export const mcpToolDiscovery = pgTable(
  "mcp_tool_discovery",
  {
    id: uuidv7("id").primaryKey(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => robinhoodConnection.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    classification: toolRiskEnum("classification").notNull(),
    exposeToAgent: boolean("expose_to_agent").notNull().default(false),
    schemaHash: text("schema_hash"),
    description: text("description"),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>(),
    outputSchema: jsonb("output_schema").$type<Record<string, unknown>>(),
    annotations: jsonb("annotations").$type<Record<string, unknown>>(),
    toolMeta: jsonb("tool_meta").$type<Record<string, unknown>>(),
    discoveredFingerprint: text("discovered_fingerprint"),
    approvedFingerprint: text("approved_fingerprint"),
    driftStatus: mcpToolDriftStatusEnum("drift_status").notNull().default("unreviewed"),
    policyRevision: text("policy_revision"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => user.id, { onDelete: "set null" }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("mcp_tool_connection_name_unique").on(table.connectionId, table.toolName),
    index("mcp_tool_classification_idx").on(table.classification, table.lastSeenAt),
  ],
);

// ---------------------------------------------------------------------------
// trading_policies (§14.4, §11.2)
// ---------------------------------------------------------------------------
export const tradingPolicy = pgTable("trading_policies", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  mode: tradingModeEnum("mode").notNull().default("confirm_all"),
  equitiesEnabled: boolean("equities_enabled").notNull().default(true),
  optionsEnabled: boolean("options_enabled").notNull().default(true),
  cryptoEnabled: boolean("crypto_enabled").notNull().default(true),
  maxSingleOrderNotional: money("max_single_order_notional").notNull(),
  maxDailyPlacedNotional: money("max_daily_placed_notional").notNull(),
  maxOpenOrders: integer("max_open_orders").notNull().default(10),
  allowMarketOrders: boolean("allow_market_orders").notNull().default(true),
  confirmationTtlSeconds: integer("confirmation_ttl_seconds").notNull().default(300),
  autonomousEquitiesEnabled: boolean("autonomous_equities_enabled").notNull().default(false),
  autonomousCryptoEnabled: boolean("autonomous_crypto_enabled").notNull().default(false),
  autonomousDisclosureVersion: text("autonomous_disclosure_version"),
  autonomousAcknowledgedAt: timestamp("autonomous_acknowledged_at", { withTimezone: true }),
  autonomousAcknowledgedIpHash: text("autonomous_acknowledged_ip_hash"),
  enforcedVersion: integer("enforced_version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// conversations / messages (§14.4)
// ---------------------------------------------------------------------------
export const conversation = pgTable(
  "conversations",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Conversation source/channel (§16.6): web_chat | a2a_inbound |
    // a2a_outbound_result. A2A callers can never list/read web conversations
    // unless an explicit mapping and authorization path exists.
    channel: text("channel").notNull().default("web_chat"),
    title: text("title").notNull(),
    summaryText: text("summary_text"),
    summaryThroughSequence: bigint("summary_through_sequence", { mode: "number" }).notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    // STORED generated column backing the conversation search GIN index
    // (§14.5). Declared so Drizzle never drops or rewrites the DB column;
    // search queries filter on it instead of recomputing to_tsvector inline.
    searchDocument: customType<{ data: unknown; driverData: string }>({
      dataType: () => "tsvector",
      toDriver: (value) => String(value),
      fromDriver: (value) => value,
    })("search_document").generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(title, '') || ' ' || coalesce(summary_text, ''))`,
    ),
  },
  (table) => [
    index("conversation_user_updated_idx").on(table.userId, table.updatedAt),
    index("conversations_title_trgm_gin").using("gin", sql`${table.title} gin_trgm_ops`),
    // The conversation search's `summary_text ILIKE '%query%'` arm previously
    // had no index (only title was trgm-indexed); a trgm GIN on summary_text
    // lets that arm scan an index instead of the whole table.
    index("conversations_summary_trgm_gin").using("gin", sql`${table.summaryText} gin_trgm_ops`),
    index("conversations_search_document_gin").using("gin", table.searchDocument),
  ],
);

export const message = pgTable(
  "messages",
  {
    id: uuidv7("id").primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    role: messageRoleEnum("role").notNull(),
    parts: jsonb("parts").$type<unknown[]>().notNull(),
    plainText: text("plain_text"),
    providerId: text("provider_id"),
    modelId: text("model_id"),
    runId: uuid("run_id"),
    providerMessageId: text("provider_message_id"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("messages_conversation_sequence_unique").on(table.conversationId, table.sequence),
    uniqueIndex("messages_conversation_provider_message_unique").on(table.conversationId, table.providerMessageId),
    index("messages_conversation_created_idx").on(table.conversationId, table.createdAt),
    index("messages_user_created_idx").on(table.userId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// agent_runs / agent_steps / tool_calls (§14.4)
// ---------------------------------------------------------------------------
export const agentRun = pgTable(
  "agent_runs",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references(() => conversation.id, { onDelete: "set null" }),
    status: runStatusEnum("status").notNull().default("queued"),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    providerConfigVersion: text("provider_config_version"),
    modelPinned: boolean("model_pinned").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    latencyMs: integer("latency_ms"),
    errorCode: text("error_code"),
    errorSummary: text("error_summary"),
    createdAt: createdAt(),
  },
  (table) => [
    index("agent_run_user_created_idx").on(table.userId, table.createdAt),
    index("agent_run_conversation_created_idx").on(table.conversationId, table.createdAt),
    index("agent_run_status_started_idx").on(table.status, table.startedAt),
    index("agent_run_completed_created_idx").on(table.createdAt).where(sql`${table.status} = 'completed'`),
  ],
);

export const agentRunMcpConnection = pgTable(
  "agent_run_mcp_connections",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRun.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id"),
    sourceConnectionId: uuid("source_connection_id").notNull(),
    driver: text("driver").notNull(),
    labelSnapshot: text("label_snapshot").notNull(),
    sourceSnapshot: text("source_snapshot").notNull(),
    catalogKeySnapshot: text("catalog_key_snapshot"),
    endpointOriginSnapshot: text("endpoint_origin_snapshot").notNull(),
    endpointUrlHashSnapshot: text("endpoint_url_hash_snapshot").notNull(),
    endpointPathHashSnapshot: text("endpoint_path_hash_snapshot").notNull(),
    authFingerprintSnapshot: text("auth_fingerprint_snapshot").notNull(),
    catalogRevisionSnapshot: text("catalog_revision_snapshot").notNull(),
    configurationRevisionSnapshot: integer("configuration_revision_snapshot").notNull(),
    discoveryFingerprintSnapshot: text("discovery_fingerprint_snapshot").notNull(),
    serverNameSnapshot: text("server_name_snapshot"),
    serverVersionSnapshot: text("server_version_snapshot"),
    protocolVersionSnapshot: text("protocol_version_snapshot"),
    statusSnapshot: text("status_snapshot").notNull(),
    approvedToolsSnapshot: jsonb("approved_tools_snapshot").$type<unknown[]>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.driver, table.sourceConnectionId] }),
    index("agent_run_mcp_connection_source_idx").on(table.sourceConnectionId, table.createdAt),
  ],
);

export const agentStep = pgTable(
  "agent_steps",
  {
    id: uuidv7("id").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRun.id, { onDelete: "cascade" }),
    stepIndex: integer("step_index").notNull(),
    finishReason: text("finish_reason"),
    usage: jsonb("usage").$type<Record<string, unknown>>(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("agent_step_run_step_unique").on(table.runId, table.stepIndex)],
);

export const toolCall = pgTable(
  "tool_calls",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRun.id, { onDelete: "cascade" }),
    stepId: uuid("step_id").references(() => agentStep.id, { onDelete: "set null" }),
    providerToolCallId: text("provider_tool_call_id"),
    toolName: text("tool_name").notNull(),
    classification: toolRiskEnum("classification").notNull(),
    connectionId: uuid("connection_id"),
    catalogKey: text("catalog_key"),
    sourceToolName: text("source_tool_name"),
    modelToolName: text("model_tool_name"),
    approvedFingerprint: text("approved_fingerprint"),
    inputNormalized: jsonb("input_normalized").$type<unknown>().notNull(),
    inputHash: text("input_hash"),
    outputNormalized: jsonb("output_normalized").$type<unknown>(),
    rawOutputRedacted: jsonb("raw_output_redacted").$type<unknown>(),
    status: toolCallStatusEnum("status").notNull().default("ok"),
    approvalId: uuid("approval_id"),
    errorCode: text("error_code"),
    inputBytes: integer("input_bytes"),
    outputBytes: integer("output_bytes"),
    outputHash: text("output_hash"),
    outputTruncated: boolean("output_truncated"),
    upstreamDurationMs: integer("upstream_duration_ms"),
    sanitizationSummary: jsonb("sanitization_summary").$type<Record<string, unknown>>(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("tool_call_run_provider_id_unique").on(table.runId, table.providerToolCallId),
    index("tool_call_run_started_idx").on(table.runId, table.startedAt),
    index("tool_call_user_started_idx").on(table.userId, table.startedAt),
  ],
);

// ---------------------------------------------------------------------------
// trade_intents (§11.3, §11.4, §14.4)
// ---------------------------------------------------------------------------
export const tradeIntent = pgTable(
  "trade_intents",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    robinhoodConnectionId: uuid("robinhood_connection_id")
      .notNull()
      .references(() => robinhoodConnection.id, { onDelete: "restrict" }),
    conversationId: uuid("conversation_id").references(() => conversation.id, { onDelete: "set null" }),
    automationRunId: uuid("automation_run_id"),
    runId: uuid("run_id").references(() => agentRun.id, { onDelete: "set null" }),
    source: tradeSourceEnum("source").notNull().default("chat"),
    assetClass: assetClassEnum("asset_class").notNull(),
    status: tradeStatusEnum("status").notNull().default("draft"),
    accountId: text("account_id").notNull(),
    instrumentKey: text("instrument_key"),
    symbol: text("symbol").notNull(),
    side: tradeSideEnum("side").notNull(),
    orderType: orderTypeEnum("order_type").notNull(),
    timeInForce: timeInForceEnum("time_in_force"),
    quantity: money("quantity"),
    notionalUsd: money("notional_usd"),
    limitPrice: money("limit_price"),
    stopPrice: money("stop_price"),
    policyId: uuid("policy_id").references(() => tradingPolicy.userId, { onDelete: "restrict" }),
    policyVersion: integer("policy_version"),
    previewPayload: jsonb("preview_payload").$type<unknown>(),
    previewHash: text("preview_hash"),
    previewedAt: timestamp("previewed_at", { withTimezone: true }),
    previewExpiresAt: timestamp("preview_expires_at", { withTimezone: true }),
    policySnapshot: jsonb("policy_snapshot").$type<unknown>(),
    clientIdempotencyKey: text("client_idempotency_key").notNull(),
    robinhoodOrderId: text("robinhood_order_id"),
    submissionResult: jsonb("submission_result").$type<unknown>(),
    lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("trade_intent_user_idempotency_unique").on(table.userId, table.clientIdempotencyKey),
    index("trade_intent_user_created_idx").on(table.userId, table.createdAt),
    index("trade_intent_status_idx").on(table.status, table.updatedAt),
    index("trade_intents_symbol_trgm_gin").using("gin", sql`${table.symbol} gin_trgm_ops`),
    check(
      "trade_intent_quantity_or_notional",
      sql`((${table.quantity} IS NULL AND ${table.notionalUsd} IS NULL) OR ((${table.quantity} IS NOT NULL) <> (${table.notionalUsd} IS NOT NULL)))`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// trade_approvals (§14.4)
// ---------------------------------------------------------------------------
export const tradeApproval = pgTable(
  "trade_approvals",
  {
    id: uuidv7("id").primaryKey(),
    tradeIntentId: uuid("trade_intent_id")
      .notNull()
      .references(() => tradeIntent.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: approvalStatusEnum("status").notNull().default("pending"),
    source: approvalSourceEnum("source").notNull().default("user"),
    boundPreviewHash: text("bound_preview_hash").notNull(),
    policyVersion: integer("policy_version"),
    materialFields: jsonb("material_fields").$type<Record<string, string | boolean | null>>(),
    decisionAt: timestamp("decision_at", { withTimezone: true }),
    decisionSessionId: text("decision_session_id"),
    decisionIpHash: text("decision_ip_hash"),
    stepUpMethod: text("step_up_method"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("trade_approval_intent_idx").on(table.tradeIntentId, table.createdAt),
    index("trade_approval_user_pending_idx").on(table.userId, table.status, table.expiresAt),
  ],
);

export const executionAttempt = pgTable(
  "execution_attempts",
  {
    id: uuidv7("id").primaryKey(),
    tradeIntentId: uuid("trade_intent_id")
      .notNull()
      .references(() => tradeIntent.id, { onDelete: "cascade" }),
    approvalId: uuid("approval_id")
      .notNull()
      .references(() => tradeApproval.id, { onDelete: "restrict" }),
    attemptNumber: integer("attempt_number").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    result: executionResultEnum("result").notNull().default("pending"),
    robinhoodOrderId: text("robinhood_order_id"),
    requestPayload: jsonb("request_payload").$type<unknown>().notNull(),
    responsePayload: jsonb("response_payload").$type<unknown>(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("execution_attempt_idempotency_unique").on(table.idempotencyKey),
    uniqueIndex("execution_attempt_intent_number_unique").on(table.tradeIntentId, table.attemptNumber),
    index("execution_attempt_order_idx").on(table.robinhoodOrderId),
  ],
);

// ---------------------------------------------------------------------------
// automations (§12, §14.4)
// ---------------------------------------------------------------------------
export const automation = pgTable(
  "automations",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: automationStatusEnum("status").notNull().default("active"),
    definitionType: automationDefinitionTypeEnum("definition_type").notNull(),
    definition: jsonb("definition").$type<unknown>().notNull(),
    currentVersion: integer("current_version").notNull().default(1),
    schedulerKey: text("scheduler_key").notNull(),
    nextEvaluationAt: timestamp("next_evaluation_at", { withTimezone: true }),
    lastEvaluatedAt: timestamp("last_evaluated_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("automation_scheduler_key_unique").on(table.schedulerKey),
    index("automation_user_status_idx").on(table.userId, table.status),
    index("automation_next_eval_idx").on(table.status, table.nextEvaluationAt),
  ],
);

export const automationVersion = pgTable(
  "automation_versions",
  {
    id: uuidv7("id").primaryKey(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automation.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    definition: jsonb("definition").$type<unknown>().notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("automation_version_automation_version_unique").on(table.automationId, table.version)],
);

export const automationRun = pgTable(
  "automation_runs",
  {
    id: uuidv7("id").primaryKey(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automation.id, { onDelete: "cascade" }),
    automationVersion: integer("automation_version").notNull(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    evaluatedAt: timestamp("evaluated_at", { withTimezone: true }),
    status: automationRunStatusEnum("status").notNull().default("pending"),
    observedValue: money("observed_value"),
    tradeIntentId: uuid("trade_intent_id").references(() => tradeIntent.id, { onDelete: "set null" }),
    errorCode: text("error_code"),
    errorSummary: text("error_summary"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("automation_run_scheduled_unique").on(table.automationId, table.scheduledFor),
    index("automation_run_automation_idx").on(table.automationId, table.evaluatedAt),
  ],
);

// ---------------------------------------------------------------------------
// audit_events (§14.4)
// ---------------------------------------------------------------------------
export const auditEvent = pgTable(
  "audit_events",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    actorType: auditActorEnum("actor_type").notNull(),
    actorId: text("actor_id"),
    eventType: text("event_type").notNull(),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    requestId: text("request_id"),
    runId: uuid("run_id"),
    summary: text("summary"),
    metadataRedacted: jsonb("metadata_redacted")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (table) => [
    index("audit_event_user_created_idx").on(table.userId, table.createdAt),
    index("audit_event_entity_idx").on(table.entityType, table.entityId, table.createdAt),
    index("audit_event_type_created_idx").on(table.eventType, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// usage_daily (§14.4)
// ---------------------------------------------------------------------------
export const usageDaily = pgTable(
  "usage_daily",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" }).notNull().default(0),
    cachedInputTokens: bigint("cached_input_tokens", { mode: "number" }).notNull().default(0),
    runs: integer("runs").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.day, table.providerId, table.modelId] }),
    index("usage_daily_day_idx").on(table.day),
  ],
);

export const usageRollupDirtyDay = pgTable("usage_rollup_dirty_days", {
  day: date("day").primaryKey(),
});

// ---------------------------------------------------------------------------
// notifications / outbox / market cache (application records)
// ---------------------------------------------------------------------------
const emailMessageStatusEnum = pgEnum("email_message_status", [
  "pending", "sent", "failed", "sending", "expired", "delivery_unknown",
]);

/**
 * Durable transactional email messages (§13.3). The outbox and BullMQ carry
 * only the message ID. Terminal delivery clears the body immediately; the
 * maintenance sweep prunes the remaining delivery metadata.
 */
export const emailMessage = pgTable(
  "email_messages",
  {
    id: uuidv7("id").primaryKey(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    status: emailMessageStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    deliveryStartedAt: timestamp("delivery_started_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("email_message_status_created_idx").on(table.status, table.createdAt),
    index("email_message_status_expiry_idx").on(table.status, table.expiresAt),
    check("email_message_claim_state", sql`(${table.status}::text = 'sending') = (${table.deliveryStartedAt} IS NOT NULL)`),
  ],
);

export const notification = pgTable(
  "notifications",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    status: notificationStatusEnum("status").notNull().default("unread"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("notification_user_status_idx").on(table.userId, table.status, table.createdAt),
    index("notification_inbox_idx").on(table.userId, table.createdAt, table.id).where(sql`${table.status} <> 'dismissed'`),
  ],
);

export const outboxEvent = pgTable(
  "outbox_events",
  {
    id: uuidv7("id").primaryKey(),
    topic: text("topic").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull(),
    status: outboxStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (table) => [index("outbox_pending_idx").on(table.status, table.availableAt)],
);

// ---------------------------------------------------------------------------
// watchlists (local convenience records; brokerage watchlists remain
// authoritative through the Robinhood MCP, §10.6)
// ---------------------------------------------------------------------------
export const watchlist = pgTable(
  "watchlists",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("watchlist_user_name_unique").on(table.userId, table.name)],
);

// ---------------------------------------------------------------------------
// todo_items (user task list in agent sidebar)
// ---------------------------------------------------------------------------
export const todoItem = pgTable(
  "todo_items",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    completed: boolean("completed").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("todo_item_user_sort_idx").on(table.userId, table.sortOrder)],
);

// ---------------------------------------------------------------------------
// watchlist_symbol_orders (local symbol order overlay for brokerage watchlists)
// ---------------------------------------------------------------------------
export const watchlistSymbolOrder = pgTable(
  "watchlist_symbol_orders",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    watchlistId: text("watchlist_id").notNull(),
    symbolOrder: jsonb("symbol_order")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.watchlistId] })],
);

// Drizzle Kit discovers PostgreSQL enum definitions through the schema module's
// exports. Keep these public even though application code generally consumes
// them through their columns, otherwise a later migration can incorrectly
// interpret every existing enum as removed.
export {
  approvalSourceEnum,
  approvalStatusEnum,
  assetClassEnum,
  auditActorEnum,
  automationDefinitionTypeEnum,
  automationRunStatusEnum,
  automationStatusEnum,
  connectionStatusEnum,
  emailMessageStatusEnum,
  executionResultEnum,
  mcpAuthTypeEnum,
  mcpConnectionSourceEnum,
  mcpConnectionStatusEnum,
  mcpToolDriftStatusEnum,
  mcpToolPermissionEnum,
  mcpTransportEnum,
  messageRoleEnum,
  notificationStatusEnum,
  orderTypeEnum,
  outboxStatusEnum,
  runStatusEnum,
  timeInForceEnum,
  toolCallStatusEnum,
  toolRiskEnum,
  tradeSideEnum,
  tradeSourceEnum,
  tradeStatusEnum,
  tradingModeEnum,
};
