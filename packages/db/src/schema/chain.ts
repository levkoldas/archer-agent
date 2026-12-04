/**
 * Robinhood Chain onchain plane persistence (§15, §16). Chain transactions get
 * their own tables rather than being shoehorned into trade_intent. No raw
 * private key is ever persisted; session secrets are references only.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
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

// ---------------------------------------------------------------------------
// Enums (§10, §12, §15)
// ---------------------------------------------------------------------------
const chainExecutionModeEnum = pgEnum("chain_execution_mode", [
  "external_wallet",
  "wallet_batch",
  "smart_account",
  "delegated_session",
]);

const chainExecutionAccountStatusEnum = pgEnum("chain_execution_account_status", [
  "active",
  "revoked",
  "expired",
  "error",
]);

const chainActionStatusEnum = pgEnum("chain_action_status", [
  "draft",
  "normalizing",
  "quoting",
  "simulating",
  "simulation_failed",
  "eligibility_denied",
  "policy_denied",
  "awaiting_approval",
  "awaiting_wallet_signature",
  "approved",
  "signing",
  "submitting",
  "submitted",
  "soft_confirmed",
  "posted_to_l1",
  "finalized",
  "reverted",
  "failed",
  "unknown",
  "reconciliation_required",
  "expired",
  "cancelled",
]);

const chainApprovalStatusEnum = pgEnum("chain_approval_status", [
  "pending",
  "approved",
  "denied",
  "expired",
  "invalidated",
]);

const chainApprovalSourceEnum = pgEnum("chain_approval_source", ["user", "policy", "delegated_session"]);

const chainExecutionResultEnum = pgEnum("chain_execution_result", [
  "pending",
  "accepted",
  "ambiguous",
  "rejected",
  "failed",
]);

const chainSubmissionTypeEnum = pgEnum("chain_submission_type", [
  "transaction",
  "batch_transaction",
  "typed_data",
  "user_operation",
  "bridge",
  "provider_authorization",
]);

const chainSessionStatusEnum = pgEnum("chain_session_status", [
  "active",
  "revocation_pending",
  "revocation_failed",
  "expired",
  "revoked",
]);

const chainProviderOrderStatusEnum = pgEnum("chain_provider_order_status", [
  "created",
  "signed",
  "submitted",
  "open",
  "partially_filled",
  "filled",
  "cancelled",
  "expired",
  "failed",
]);

const chainBridgeStatusEnum = pgEnum("chain_bridge_status", [
  "source_pending",
  "source_confirmed",
  "in_flight",
  "retryable_pending",
  "retryable_redeemable",
  "destination_ready",
  "claimable",
  "claim_submitted",
  "completed",
  "failed",
]);

const chainEligibilityResultEnum = pgEnum("chain_eligibility_result", ["unverified", "eligible", "restricted"]);

const chainPolicyModeEnum = pgEnum("chain_policy_mode", ["confirm_all", "delegated_limited"]);

const chainActionSourceEnum = pgEnum("chain_action_source", ["chat", "automation", "direct_ui"]);

const chainContractRegistryStatusEnum = pgEnum("chain_contract_registry_status", [
  "verified",
  "quarantined",
  "unverified",
]);

// ---------------------------------------------------------------------------
// §15.1 chain_execution_accounts
// ---------------------------------------------------------------------------
export const chainExecutionAccount = pgTable(
  "chain_execution_accounts",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    walletAddressId: uuid("wallet_address_id"),
    chainId: integer("chain_id").notNull(),
    address: text("address").notNull(),
    mode: chainExecutionModeEnum("mode").notNull(),
    provider: text("provider").notNull(),
    smartAccountType: text("smart_account_type"),
    capabilities: jsonb("capabilities")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    delegationMetadata: jsonb("delegation_metadata").$type<Record<string, unknown>>(),
    status: chainExecutionAccountStatusEnum("status").notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("chain_execution_account_scope_unique").on(table.userId, table.chainId, table.address, table.mode),
    index("chain_execution_account_user_idx").on(table.userId, table.chainId),
    check("chain_execution_account_address_check", sql`${table.address} ~ '^0x[0-9A-Fa-f]{40}$'`),
  ],
);

// ---------------------------------------------------------------------------
// §15.2 chain_action_intents
// ---------------------------------------------------------------------------
export const chainActionIntent = pgTable(
  "chain_action_intents",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    executionAccountId: uuid("execution_account_id").references(() => chainExecutionAccount.id, {
      onDelete: "restrict",
    }),
    /** Bound delegated session when the action executes through a session. */
    sessionId: uuid("session_id").references(() => chainSession.id, {
      onDelete: "restrict",
    }),
    automationRunId: uuid("automation_run_id"),
    chainId: integer("chain_id").notNull(),
    source: chainActionSourceEnum("source").notNull().default("chat"),
    actionClass: text("action_class").notNull(),
    kind: text("kind").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    protocol: text("protocol"),
    target: text("target"),
    normalizedPayload: jsonb("normalized_payload").$type<unknown>().notNull(),
    normalizedHash: text("normalized_hash").notNull(),
    assetFlows: jsonb("asset_flows").$type<unknown>(),
    quoteProvider: text("quote_provider"),
    quoteId: text("quote_id"),
    quotePayload: jsonb("quote_payload").$type<unknown>(),
    quoteExpiresAt: timestamp("quote_expires_at", { withTimezone: true }),
    simulationBlock: bigint("simulation_block", { mode: "bigint" }),
    simulationPayload: jsonb("simulation_payload").$type<unknown>(),
    simulationHash: text("simulation_hash"),
    policyId: uuid("policy_id"),
    policyVersion: integer("policy_version"),
    policySnapshot: jsonb("policy_snapshot").$type<unknown>(),
    policyHash: text("policy_hash"),
    /** Canonical plan hash binding every byte that affects execution (§14). */
    planHash: text("plan_hash"),
    /** Canonical approval digest H(canonical ActionApprovalMaterial) (§14). */
    approvalDigest: text("approval_digest"),
    /** Richer simulation evidence: block hash, gas estimate, codehashes, timestamp. */
    simulationEvidence: jsonb("simulation_evidence").$type<unknown>(),
    /** End-to-end correlation id (conversation → quote → proposal → attempt). */
    correlationId: text("correlation_id"),
    /**
     * UI/audit origin surface for actions created outside chat (§37 of the
     * Terminal spec). e.g. "terminal". Never changes execution semantics.
     */
    originSurface: text("origin_surface"),
    /**
     * Non-execution origin metadata (flowId, assetUid, side, …) so prerequisite
     * approvals and the final swap of one Terminal trade group into a single
     * customer-visible flow (§37, §71).
     */
    originMetadata: jsonb("origin_metadata").$type<Record<string, unknown>>(),
    riskClass: text("risk_class"),
    status: chainActionStatusEnum("status").notNull().default("draft"),
    approvalExpiresAt: timestamp("approval_expires_at", { withTimezone: true }),
    executionMode: chainExecutionModeEnum("execution_mode"),
    clientIdempotencyKey: text("client_idempotency_key").notNull(),
    txHash: text("tx_hash"),
    userOpHash: text("user_op_hash"),
    walletCallId: text("wallet_call_id"),
    externalOrderId: text("external_order_id"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    softConfirmedAt: timestamp("soft_confirmed_at", { withTimezone: true }),
    postedToL1At: timestamp("posted_to_l1_at", { withTimezone: true }),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("chain_action_user_idempotency_unique").on(table.userId, table.clientIdempotencyKey),
    index("chain_action_user_created_idx").on(table.userId, table.createdAt),
    // Terminal activity (§81): one index serves both the plain user history
    // and the origin-surface-filtered view used by /api/terminal/activity.
    index("chain_action_user_origin_created_idx").on(table.userId, table.originSurface, table.createdAt),
    index("chain_action_status_idx").on(table.status, table.updatedAt),
    index("chain_action_execution_account_idx").on(table.executionAccountId, table.createdAt),
    index("chain_action_tx_hash_idx").on(table.txHash),
  ],
);

// ---------------------------------------------------------------------------
// §15.3 chain_action_approvals
// ---------------------------------------------------------------------------
export const chainActionApproval = pgTable(
  "chain_action_approvals",
  {
    id: uuidv7("id").primaryKey(),
    chainActionIntentId: uuid("chain_action_intent_id")
      .notNull()
      .references(() => chainActionIntent.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: chainApprovalStatusEnum("status").notNull().default("pending"),
    source: chainApprovalSourceEnum("source").notNull().default("user"),
    boundDigest: text("bound_digest").notNull(),
    simulationHash: text("simulation_hash"),
    policyHash: text("policy_hash"),
    decisionSessionId: text("decision_session_id"),
    stepUpSource: text("step_up_source"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (table) => [
    index("chain_approval_intent_idx").on(table.chainActionIntentId, table.createdAt),
    index("chain_approval_user_pending_idx").on(table.userId, table.status, table.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// §15.4 chain_execution_attempts
// ---------------------------------------------------------------------------
export const chainExecutionAttempt = pgTable(
  "chain_execution_attempts",
  {
    id: uuidv7("id").primaryKey(),
    chainActionIntentId: uuid("chain_action_intent_id")
      .notNull()
      .references(() => chainActionIntent.id, { onDelete: "cascade" }),
    approvalId: uuid("approval_id").references(() => chainActionApproval.id, { onDelete: "restrict" }),
    attemptNumber: integer("attempt_number").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    submissionType: chainSubmissionTypeEnum("submission_type").notNull(),
    requestPayload: jsonb("request_payload").$type<unknown>().notNull(),
    responsePayload: jsonb("response_payload").$type<unknown>(),
    /** Hash of the signature submitted for relayed/typed-data orders. */
    signatureHash: text("signature_hash"),
    quoteId: text("quote_id"),
    result: chainExecutionResultEnum("result").notNull().default("pending"),
    error: jsonb("error").$type<unknown>(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("chain_execution_attempt_idempotency_unique").on(table.idempotencyKey),
    uniqueIndex("chain_execution_attempt_intent_number_unique").on(table.chainActionIntentId, table.attemptNumber),
  ],
);

// ---------------------------------------------------------------------------
// §15.5 chain_transactions
// ---------------------------------------------------------------------------
export const chainTransaction = pgTable(
  "chain_transactions",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    hash: text("hash").notNull(),
    userOpHash: text("user_op_hash"),
    walletCallId: text("wallet_call_id"),
    from: text("from").notNull(),
    to: text("to"),
    nonce: bigint("nonce", { mode: "bigint" }),
    value: text("value"),
    calldataHash: text("calldata_hash"),
    blockNumber: bigint("block_number", { mode: "bigint" }),
    blockHash: text("block_hash"),
    receipt: jsonb("receipt").$type<unknown>(),
    softConfirmedAt: timestamp("soft_confirmed_at", { withTimezone: true }),
    postedToL1At: timestamp("posted_to_l1_at", { withTimezone: true }),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("chain_transaction_hash_unique").on(table.chainId, table.hash),
    index("chain_transaction_from_idx").on(table.chainId, table.from, table.createdAt),
    index("chain_transaction_userop_idx").on(table.chainId, table.userOpHash),
  ],
);

// ---------------------------------------------------------------------------
// §15.6 chain_sessions
// ---------------------------------------------------------------------------
export const chainSession = pgTable(
  "chain_sessions",
  {
    id: uuidv7("id").primaryKey(),
    ownerExecutionAccountId: uuid("owner_execution_account_id")
      .notNull()
      .references(() => chainExecutionAccount.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    chainId: integer("chain_id").notNull(),
    provider: text("provider").notNull(),
    providerSessionId: text("provider_session_id"),
    sessionPublicKey: text("session_public_key"),
    /** Reference to secure key storage — never raw key bytes. */
    secretKeyReference: text("secret_key_reference"),
    permissionPayload: jsonb("permission_payload").$type<unknown>().notNull(),
    permissionHash: text("permission_hash").notNull(),
    /** The user-requested permission policy, stored verbatim. */
    requestedPermissionPayload: jsonb("requested_permission_payload").$type<unknown>(),
    /** The normalized permission actually granted by the AA provider. */
    grantedPermissionPayload: jsonb("granted_permission_payload").$type<unknown>(),
    grantedPermissionHash: text("granted_permission_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    status: chainSessionStatusEnum("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (table) => [
    index("chain_session_account_idx").on(table.ownerExecutionAccountId, table.status),
    index("chain_session_user_idx").on(table.userId, table.status, table.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// §15.7 chain_contract_registry
// ---------------------------------------------------------------------------
export const chainContractRegistryEntry = pgTable(
  "chain_contract_registry",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    address: text("address").notNull(),
    protocol: text("protocol").notNull(),
    contractName: text("contract_name").notNull(),
    version: text("version"),
    abi: jsonb("abi").$type<unknown>(),
    abiHash: text("abi_hash"),
    sourceUrl: text("source_url"),
    proxyType: text("proxy_type"),
    implementationAddress: text("implementation_address"),
    bytecodeHash: text("bytecode_hash"),
    verified: boolean("verified").notNull().default(false),
    riskClass: text("risk_class"),
    status: chainContractRegistryStatusEnum("status").notNull().default("verified"),
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull().defaultNow(),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("chain_contract_registry_scope_unique").on(table.chainId, table.address),
    index("chain_contract_registry_protocol_idx").on(table.chainId, table.protocol),
  ],
);

// ---------------------------------------------------------------------------
// §15.8 chain_token_registry
// ---------------------------------------------------------------------------
export const chainTokenRegistryEntry = pgTable(
  "chain_token_registry",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    address: text("address").notNull(),
    standard: text("standard").notNull(),
    symbol: text("symbol"),
    name: text("name"),
    decimals: integer("decimals"),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id"),
    robinhoodUid: text("robinhood_uid"),
    isin: text("isin"),
    sourceVersion: text("source_version"),
    sourceGeneratedAt: timestamp("source_generated_at", { withTimezone: true }),
    currentMultiplier: text("current_multiplier"),
    pendingMultiplier: text("pending_multiplier"),
    pendingMultiplierEffectiveAt: timestamp("pending_multiplier_effective_at", { withTimezone: true }),
    assetStatus: text("asset_status"),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastRefreshedAt: timestamp("last_refreshed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("chain_token_registry_scope_unique").on(table.chainId, table.address),
    index("chain_token_registry_robinhood_uid_idx").on(table.robinhoodUid),
    index("chain_token_registry_symbol_idx").on(table.chainId, table.symbol),
    index("chain_token_registry_status_idx").on(table.chainId, table.sourceType, table.assetStatus),
    // Functional indexes for the case-insensitive symbol/address lookups used
    // by the BFF hot paths (`resolveRhjStockTokenBySymbol` /
    // `resolveRhjStockTokenByAddress` compare `lower(...) = lower(...)`), which
    // the plain-column indexes above cannot serve.
    index("chain_token_registry_symbol_lower_idx").using("btree", sql`lower(${table.symbol})`),
    index("chain_token_registry_address_lower_idx").using("btree", sql`lower(${table.address})`),
  ],
);

// ---------------------------------------------------------------------------
// §15.9 chain_oracle_registry
// ---------------------------------------------------------------------------
export const chainOracleRegistryEntry = pgTable(
  "chain_oracle_registry",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    assetAddress: text("asset_address").notNull(),
    oracleType: text("oracle_type").notNull(),
    feedAddress: text("feed_address").notNull(),
    streamId: text("stream_id"),
    decimals: integer("decimals"),
    heartbeatSeconds: integer("heartbeat_seconds"),
    semantics: text("semantics").notNull(),
    sourceUrl: text("source_url"),
    /** Operational state (§11): active | missing | quarantined | deprecated. */
    status: text("status").notNull().default("active"),
    /** Verification + provenance metadata (§11). */
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastRefreshedAt: timestamp("last_refreshed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("chain_oracle_registry_scope_unique").on(table.chainId, table.assetAddress, table.oracleType),
    index("chain_oracle_registry_feed_idx").on(table.chainId, table.feedAddress),
    index("chain_oracle_registry_status_idx").on(table.chainId, table.status),
  ],
);

// ---------------------------------------------------------------------------
// §16 Stock Token market-data persistence. PostgreSQL is the durable source
// of truth; Valkey is only an acceleration layer. The worker (never the BFF)
// writes these tables.
// ---------------------------------------------------------------------------

/**
 * §16.1 One row per Stock Token: durable current market state so the API has
 * last-known-good data even after Valkey restarts.
 */
export const stockTokenMarketState = pgTable(
  "stock_token_market_state",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    feedAddress: text("feed_address"),
    latestRoundId: text("latest_round_id"),
    latestAnswerRaw: text("latest_answer_raw"),
    latestDecimals: integer("latest_decimals"),
    latestPriceUsd: numeric("latest_price_usd", { precision: 50, scale: 24 }),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    lastObservedAt: timestamp("last_observed_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    oraclePaused: boolean("oracle_paused").notNull().default(false),
    sequencerStatus: text("sequencer_status").notNull().default("unknown"),
    /** initializing | healthy | off_hours | paused | sequencer_down | sequencer_grace | stale | feed_missing | invalid | unknown */
    health: text("health").notNull().default("unknown"),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("stock_token_market_state_scope_unique").on(table.chainId, table.tokenAddress),
    index("stock_token_market_state_feed_idx").on(table.chainId, table.feedAddress),
  ],
);

/**
 * §16.2 One row per genuinely observed oracle round. Round/answer values
 * are stored as exact integer strings — they exceed JavaScript's safe integer
 * range and must never cross `Number(bigint)` boundaries.
 */
export const stockTokenOracleRound = pgTable(
  "stock_token_oracle_round",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    feedAddress: text("feed_address").notNull(),
    roundId: text("round_id").notNull(),
    answerRaw: text("answer_raw").notNull(),
    decimals: integer("decimals").notNull(),
    priceUsd: numeric("price_usd", { precision: 50, scale: 24 }).notNull(),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("stock_token_oracle_round_feed_round_unique").on(table.chainId, table.feedAddress, table.roundId),
    index("stock_token_oracle_round_token_time_idx").on(table.chainId, table.tokenAddress, table.sourceUpdatedAt),
  ],
);

/**
 * §16.3 Materialized chart bars (1m/5m/1h/1d). Candles are built only from
 * genuinely observed rounds; empty periods remain empty (no fabricated
 * points) and no volume is ever stored or rendered.
 */
export const stockTokenPriceCandle = pgTable(
  "stock_token_price_candle",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    interval: text("interval").notNull(),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    open: numeric("open", { precision: 50, scale: 24 }).notNull(),
    high: numeric("high", { precision: 50, scale: 24 }).notNull(),
    low: numeric("low", { precision: 50, scale: 24 }).notNull(),
    close: numeric("close", { precision: 50, scale: 24 }).notNull(),
    sampleCount: integer("sample_count").notNull().default(1),
    firstSourceUpdatedAt: timestamp("first_source_updated_at", { withTimezone: true }).notNull(),
    lastSourceUpdatedAt: timestamp("last_source_updated_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("stock_token_price_candle_scope_unique").on(
      table.chainId,
      table.tokenAddress,
      table.interval,
      table.bucketStart,
    ),
  ],
);

/**
 * §33 Resumable backfill checkpoint. Backfill survives deploys, RPC failures,
 * restarts and feed upgrades by persisting phase + next local round.
 */
export const stockTokenBackfillState = pgTable(
  "stock_token_backfill_state",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    feedAddress: text("feed_address").notNull(),
    currentPhase: bigint("current_phase", { mode: "bigint" }),
    nextLocalRound: bigint("next_local_round", { mode: "bigint" }),
    earliestTimestamp: timestamp("earliest_timestamp", { withTimezone: true }),
    latestTimestamp: timestamp("latest_timestamp", { withTimezone: true }),
    /** pending | running | complete | failed */
    status: text("status").notNull().default("pending"),
    lastError: text("last_error"),
    updatedAt: updatedAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("stock_token_backfill_scope_unique").on(table.chainId, table.tokenAddress, table.feedAddress),
  ],
);

// ---------------------------------------------------------------------------
// §14 DEX Screener Stock Token market persistence (zero-Chainlink migration).
// These tables are semantically distinct from the retired oracle tables above:
// they describe the DEX Screener execution-market surface (pools, selected
// pair, locally sampled candles), never the RHJ reference value.
// ---------------------------------------------------------------------------

/**
 * §14.1 Eligible DEX Screener candidate pools for canonical Stock Token/USDG
 * markets. `pair_id` is an OPAQUE provider identifier (Uniswap v4 pool ids
 * are 32-byte values, not EVM addresses) and is stored as text.
 */
export const stockTokenDexPair = pgTable(
  "stock_token_dex_pair",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    provider: text("provider").notNull(),
    providerChainId: text("provider_chain_id").notNull(),
    pairId: text("pair_id").notNull(),
    dexId: text("dex_id"),
    pairUrl: text("pair_url"),
    baseTokenAddress: text("base_token_address").notNull(),
    quoteTokenAddress: text("quote_token_address").notNull(),
    labels: jsonb("labels").$type<string[] | null>(),
    pairCreatedAt: timestamp("pair_created_at", { withTimezone: true }),

    lastPriceUsd: numeric("last_price_usd", { precision: 50, scale: 24 }),
    lastLiquidityUsd: numeric("last_liquidity_usd", { precision: 50, scale: 24 }),
    lastVolume24hUsd: numeric("last_volume_24h_usd", { precision: 50, scale: 24 }),
    lastPriceChange24hPct: numeric("last_price_change_24h_pct", { precision: 50, scale: 24 }),
    lastTxns24h: jsonb("last_txns_24h").$type<{ buys: number | null; sells: number | null } | null>(),

    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("stock_token_dex_pair_scope_unique").on(
      table.chainId,
      table.tokenAddress,
      table.provider,
      table.pairId,
    ),
    index("stock_token_dex_pair_token_idx").on(table.chainId, table.tokenAddress),
  ],
);

/**
 * §14.2 One row per Stock Token: the currently selected DEX Screener pair and
 * the DEX market surface status. This status describes the DEX market surface
 * (`initializing | active | stale | no_pair | unavailable`) — never the RHJ
 * reference health.
 */
export const stockTokenDexMarketState = pgTable(
  "stock_token_dex_market_state",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    symbol: text("symbol"),
    selectedPairId: text("selected_pair_id"),
    selectedDexId: text("selected_dex_id"),
    selectionVersion: integer("selection_version").notNull().default(0),
    selectionReason: text("selection_reason"),
    selectedAt: timestamp("selected_at", { withTimezone: true }),
    lastPairSwitchAt: timestamp("last_pair_switch_at", { withTimezone: true }),
    lastObservedAt: timestamp("last_observed_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    /** initializing | active | stale | no_pair | unavailable */
    status: text("status").notNull().default("initializing"),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("stock_token_dex_market_state_scope_unique").on(table.chainId, table.tokenAddress)],
);

/**
 * §14.3 Locally sampled DEX Screener candles (1m/5m/1h/1d). These bars are
 * Archer's sampled observations of the selected pair's execution price —
 * `sampled_dexscreener_execution_price` — never exact trade OHLC. The
 * terminal chart keeps pool boundaries explicit: the current selection is
 * primary and prior selected-pool samples may appear only as disconnected
 * historical context.
 */
export const stockTokenDexPriceCandle = pgTable(
  "stock_token_dex_price_candle",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    pairId: text("pair_id").notNull(),
    interval: text("interval").notNull(),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    open: numeric("open", { precision: 50, scale: 24 }).notNull(),
    high: numeric("high", { precision: 50, scale: 24 }).notNull(),
    low: numeric("low", { precision: 50, scale: 24 }).notNull(),
    close: numeric("close", { precision: 50, scale: 24 }).notNull(),
    sampleCount: integer("sample_count").notNull().default(1),
    firstObservedAt: timestamp("first_observed_at", { withTimezone: true }).notNull(),
    lastObservedAt: timestamp("last_observed_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("stock_token_dex_candle_scope_unique").on(
      table.chainId,
      table.tokenAddress,
      table.pairId,
      table.interval,
      table.bucketStart,
    ),
  ],
);

// ---------------------------------------------------------------------------
// §15.10 chain_bridge_intents
// ---------------------------------------------------------------------------
export const chainBridgeIntent = pgTable(
  "chain_bridge_intents",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Transactionally-linked owning chain action intent (immutable link). */
    chainActionIntentId: uuid("chain_action_intent_id").references(() => chainActionIntent.id, {
      onDelete: "restrict",
    }),
    sourceChainId: integer("source_chain_id").notNull(),
    destinationChainId: integer("destination_chain_id").notNull(),
    sourceToken: text("source_token").notNull(),
    destinationToken: text("destination_token").notNull(),
    amount: text("amount").notNull(),
    provider: text("provider").notNull(),
    providerQuoteId: text("provider_quote_id"),
    route: jsonb("route").$type<unknown>(),
    sourceTxHash: text("source_tx_hash"),
    /** Immutable source-confirmation timestamp — never `updatedAt`. */
    sourceConfirmedAt: timestamp("source_confirmed_at", { withTimezone: true }),
    sourceConfirmationBlock: bigint("source_confirmation_block", { mode: "bigint" }),
    destinationTxHash: text("destination_tx_hash"),
    retryableTicketId: text("retryable_ticket_id"),
    messageId: text("message_id"),
    claimTxHash: text("claim_tx_hash"),
    status: chainBridgeStatusEnum("status").notNull().default("source_pending"),
    challengeEndsAt: timestamp("challenge_ends_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("chain_bridge_user_created_idx").on(table.userId, table.createdAt),
    index("chain_bridge_status_idx").on(table.status, table.updatedAt),
    index("chain_bridge_intent_idx").on(table.chainActionIntentId),
  ],
);

// ---------------------------------------------------------------------------
// §15.11 chain_eligibility
// ---------------------------------------------------------------------------
export const chainEligibility = pgTable(
  "chain_eligibility",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    capability: text("capability").notNull(),
    result: chainEligibilityResultEnum("result").notNull().default("unverified"),
    policyVersion: integer("policy_version").notNull().default(0),
    attestedAt: timestamp("attested_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.capability] })],
);

// ---------------------------------------------------------------------------
// §16 chain_policy
// ---------------------------------------------------------------------------
export const chainPolicy = pgTable("chain_policies", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  mode: chainPolicyModeEnum("mode").notNull().default("confirm_all"),
  mainnetEnabled: boolean("mainnet_enabled").notNull().default(true),
  allowTransfers: boolean("allow_transfers").notNull().default(true),
  allowSwaps: boolean("allow_swaps").notNull().default(true),
  allowTokenApprovals: boolean("allow_token_approvals").notNull().default(true),
  allowBridges: boolean("allow_bridges").notNull().default(false),
  allowLiquidity: boolean("allow_liquidity").notNull().default(false),
  allowLending: boolean("allow_lending").notNull().default(false),
  allowBorrowing: boolean("allow_borrowing").notNull().default(false),
  allowPerpetuals: boolean("allow_perpetuals").notNull().default(false),
  allowContractCalls: boolean("allow_contract_calls").notNull().default(false),
  allowContractDeployment: boolean("allow_contract_deployment").notNull().default(false),
  maximumNativePerAction: money("maximum_native_per_action"),
  maximumNativePerDay: money("maximum_native_per_day"),
  maximumTokenAmounts: jsonb("maximum_token_amounts")
    .$type<Record<string, string>>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  maximumGas: money("maximum_gas"),
  maximumSlippageBps: integer("maximum_slippage_bps").notNull().default(100),
  recipientAllowlist: jsonb("recipient_allowlist")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  contractAllowlist: jsonb("contract_allowlist")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  protocolAllowlist: jsonb("protocol_allowlist")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  tokenAllowlist: jsonb("token_allowlist")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  tokenDenylist: jsonb("token_denylist")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  maximumAllowance: money("maximum_allowance"),
  /** Token-aware allowance ceilings: token address → maximum base units. */
  maximumAllowanceTokens: jsonb("maximum_allowance_tokens")
    .$type<Record<string, string>>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  /** Explicit "never infinite approval" control, independently enforceable. */
  neverInfiniteApproval: boolean("never_infinite_approval").notNull().default(true),
  unlimitedApprovalsAllowed: boolean("unlimited_approvals_allowed").notNull().default(false),
  autonomousActionAllowlist: jsonb("autonomous_action_allowlist")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  sessionMaximumDurationSeconds: integer("session_maximum_duration_seconds").notNull().default(2_592_000),
  allowedDestinationChains: jsonb("allowed_destination_chains")
    .$type<number[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  highValueFinalityThreshold: money("high_value_finality_threshold"),
  stockTokenEligibilityRequired: boolean("stock_token_eligibility_required").notNull().default(true),
  perpetualEligibilityRequired: boolean("perpetual_eligibility_required").notNull().default(true),
  enforcedVersion: integer("enforced_version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// §31.1 provider preflight persistence. Startup preflight results so the
// operator/status UI reflects proven provider health, not config presence.
// ---------------------------------------------------------------------------
export const chainProviderPreflight = pgTable(
  "chain_provider_preflight",
  {
    id: uuidv7("id").primaryKey(),
    provider: text("provider").notNull(),
    ok: boolean("ok").notNull(),
    detail: text("detail"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("chain_provider_preflight_provider_idx").on(table.provider, table.checkedAt)],
);

// ---------------------------------------------------------------------------
// §15.13 chain_proposal_snapshots — immutable server-side quote/build output.
// The LLM only ever references a proposal by opaque id; the authoritative
// plan, economics and policy facts live here and are derived server-side.
// ---------------------------------------------------------------------------
export const chainProposalSnapshot = pgTable(
  "chain_proposal_snapshots",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    chainId: integer("chain_id").notNull(),
    actionClass: text("action_class").notNull(),
    kind: text("kind").notNull(),
    provider: text("provider").notNull(),
    quoteId: text("quote_id"),
    /** Immutable provider/build output (the full quote payload). */
    payload: jsonb("payload").$type<unknown>().notNull(),
    /** Provider execution plan (validated; null for informational/external results). */
    plan: jsonb("plan").$type<unknown>(),
    /** Server-derived ActionFacts captured at snapshot time (§16). */
    facts: jsonb("facts").$type<unknown>(),
    slippageBps: integer("slippage_bps"),
    recipient: text("recipient"),
    /**
     * Normalized execution-wallet address the proposal was built for (§24). A
     * proposal built for wallet A must never be consumed using wallet B.
     */
    executionWallet: text("execution_wallet"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    status: text("status").notNull().default("active"), // active | consumed | expired
    consumedByIntentId: uuid("consumed_by_intent_id"),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("chain_proposal_user_created_idx").on(table.userId, table.createdAt),
    index("chain_proposal_status_expiry_idx").on(table.status, table.expiresAt),
  ],
);

// ---------------------------------------------------------------------------
// §15.14 chain_provider_orders — provider-signed order lifecycle (UniswapX /
// Lighter). Provider orders are NOT EVM transactions; they get a dedicated
// lifecycle and real fill transaction hashes enter the normal finality
// tracker.
// ---------------------------------------------------------------------------
export const chainProviderOrder = pgTable(
  "chain_provider_orders",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    chainActionIntentId: uuid("chain_action_intent_id")
      .notNull()
      .references(() => chainActionIntent.id, { onDelete: "cascade" }),
    executionAttemptId: uuid("execution_attempt_id").references(() => chainExecutionAttempt.id, {
      onDelete: "set null",
    }),
    provider: text("provider").notNull(),
    externalOrderId: text("external_order_id").notNull(),
    quoteId: text("quote_id"),
    signatureHash: text("signature_hash"),
    status: chainProviderOrderStatusEnum("status").notNull().default("created"),
    /** submission_state: submitting | accepted | ambiguous | definitively_rejected | unknown */
    submissionState: text("submission_state").notNull().default("created"),
    /** Actual fill transaction hash(es) reported by the provider. */
    fillTxHashes: jsonb("fill_tx_hashes")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    payload: jsonb("payload").$type<unknown>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("chain_provider_order_scope_unique").on(table.userId, table.provider, table.externalOrderId),
    index("chain_provider_order_intent_idx").on(table.chainActionIntentId),
    index("chain_provider_order_status_idx").on(table.status, table.updatedAt),
  ],
);

// ---------------------------------------------------------------------------
// §15.15 chain_spend_reservations — atomic daily/session spend ledger. Limits
// are enforced by reserving spend inside the same transaction that evaluates
// policy, so two concurrent actions can never both pass the same remaining
// limit check.
// ---------------------------------------------------------------------------
export const chainSpendReservation = pgTable(
  "chain_spend_reservations",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    chainActionIntentId: uuid("chain_action_intent_id")
      .notNull()
      .references(() => chainActionIntent.id, { onDelete: "cascade" }),
    /** native | token */
    kind: text("kind").notNull(),
    token: text("token"),
    amountWei: text("amount_wei").notNull(),
    /** daily | session */
    period: text("period").notNull(),
    /** e.g. "2026-08-26" or the session id. */
    periodKey: text("period_key").notNull(),
    status: text("status").notNull().default("active"), // active | committed | released
    sessionId: uuid("session_id"),
    reservedAt: createdAt(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    index("chain_spend_reservation_period_idx").on(table.userId, table.period, table.periodKey, table.status),
    index("chain_spend_reservation_intent_idx").on(table.chainActionIntentId),
    index("chain_spend_reservation_active_idx").on(table.id).where(sql`${table.status} = 'active'`),
  ],
);

// Export enum definitions so Drizzle Kit retains them in generated snapshots.
export {
  chainActionSourceEnum,
  chainActionStatusEnum,
  chainApprovalSourceEnum,
  chainApprovalStatusEnum,
  chainBridgeStatusEnum,
  chainContractRegistryStatusEnum,
  chainEligibilityResultEnum,
  chainExecutionAccountStatusEnum,
  chainExecutionModeEnum,
  chainExecutionResultEnum,
  chainPolicyModeEnum,
  chainProviderOrderStatusEnum,
  chainSessionStatusEnum,
  chainSubmissionTypeEnum,
};
