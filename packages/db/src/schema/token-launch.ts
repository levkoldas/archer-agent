/** Durable, workspace-scoped state for Robinhood Chain Instant Launch. */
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
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.js";
import { chainActionIntent } from "./chain.js";

const uuidv7 = (name: string) => uuid(name).default(sql`uuidv7()`);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const tokenLaunchStatusEnum = pgEnum("token_launch_status", [
  "draft",
  "preparing",
  "awaiting_confirmation",
  "submitted",
  "confirmed",
  "finalized",
  "preparation_blocked",
  "simulation_failed",
  "rejected_by_user",
  "expired",
  "submission_failed",
  "dropped",
  "replaced",
  "reverted",
  "receipt_mismatch",
  "reorged",
  "cancelled",
]);

export const tokenLaunch = pgTable(
  "token_launches",
  {
    id: uuidv7("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientRequestId: uuid("client_request_id").notNull(),
    chainId: integer("chain_id").notNull(),
    walletAddress: text("wallet_address").notNull(),
    status: tokenLaunchStatusEnum("status").notNull().default("draft"),
    stateVersion: integer("state_version").notNull().default(1),

    protocol: text("protocol").notNull(),
    registryId: text("registry_id").notNull(),
    deploymentFingerprint: text("deployment_fingerprint").notNull(),
    strategyVariant: text("strategy_variant").notNull(),

    tokenName: text("token_name").notNull(),
    tokenSymbol: text("token_symbol").notNull(),
    description: text("description").notNull().default(""),
    website: text("website").notNull().default(""),
    imageUri: text("image_uri").notNull().default(""),
    metadataExtraData: text("metadata_extra_data").notNull().default("0x"),
    metadataEncodedHash: text("metadata_encoded_hash"),

    creatorFeesEnabled: boolean("creator_fees_enabled").notNull().default(false),
    feeBeneficiary: text("fee_beneficiary"),
    strategyAddress: text("strategy_address").notNull(),
    feeSplitterAddress: text("fee_splitter_address").notNull(),
    beneficiaryVaultAddress: text("beneficiary_vault_address").notNull(),
    strategySnapshot: jsonb("strategy_snapshot_json").$type<Record<string, unknown>>().notNull(),
    feeSplits: jsonb("fee_splits_json")
      .$type<Array<{ recipient: string; nativeBps: number; tokenBps: number; useCallback: boolean }>>()
      .notNull(),
    beneficiaryNativeBps: integer("beneficiary_native_bps").notNull().default(0),
    beneficiaryTokenBps: integer("beneficiary_token_bps").notNull().default(0),
    totalSupplyRaw: numeric("total_supply_raw", { precision: 78, scale: 0 }).notNull(),
    tokenDecimals: integer("token_decimals").notNull(),
    lpFeePips: integer("lp_fee_pips").notNull(),
    tickSpacing: integer("tick_spacing").notNull(),
    initialTick: integer("initial_tick").notNull(),
    salt: text("salt").notNull(),
    predictedTokenAddress: text("predicted_token_address"),

    transactionPlanId: uuid("transaction_plan_id").references(() => chainActionIntent.id, { onDelete: "restrict" }),
    semanticPlanHash: text("semantic_plan_hash"),
    transactionHash: text("transaction_hash"),
    transactionNonce: bigint("transaction_nonce", { mode: "bigint" }),
    receiptBlockNumber: bigint("receipt_block_number", { mode: "bigint" }),
    receiptBlockHash: text("receipt_block_hash"),

    poolId: text("pool_id"),
    poolKey: jsonb("pool_key_json").$type<Record<string, unknown>>(),
    beneficiaryTokenId: numeric("beneficiary_token_id", { precision: 78, scale: 0 }),

    simulationBlockNumber: bigint("simulation_block_number", { mode: "bigint" }),
    simulationBlockHash: text("simulation_block_hash"),
    simulationCheckedAt: timestamp("simulation_checked_at", { withTimezone: true }),
    gasEstimatedUnits: numeric("gas_estimated_units", { precision: 78, scale: 0 }),
    worstCaseNativeCost: numeric("worst_case_native_cost", { precision: 78, scale: 0 }),
    lastCheckedBlockNumber: bigint("last_checked_block_number", { mode: "bigint" }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),

    errorCode: text("error_code"),
    errorSummary: text("error_summary"),
    termsVersion: text("terms_version").notNull(),
    termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
    source: text("source").notNull().default("direct_ui"),
    sourceReference: text("source_reference"),

    createdAt: createdAt(),
    preparedAt: timestamp("prepared_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("token_launch_workspace_request_unique").on(table.workspaceId, table.clientRequestId),
    uniqueIndex("token_launch_transaction_hash_unique")
      .on(table.chainId, table.transactionHash)
      .where(sql`${table.transactionHash} is not null`),
    index("token_launch_workspace_created_idx").on(table.workspaceId, table.createdAt.desc()),
    index("token_launch_wallet_created_idx").on(table.walletAddress, table.chainId, table.createdAt.desc()),
    index("token_launch_status_updated_idx").on(table.status, table.updatedAt),
    index("token_launch_predicted_token_idx").on(table.chainId, table.predictedTokenAddress),
    index("token_launch_plan_idx").on(table.transactionPlanId),
    check("token_launch_chain_check", sql`${table.chainId} = 4663`),
    check("token_launch_wallet_check", sql`${table.walletAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_salt_check", sql`${table.salt} ~ '^0x[0-9a-fA-F]{64}$'`),
    check("token_launch_strategy_address_check", sql`${table.strategyAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_fee_splitter_address_check", sql`${table.feeSplitterAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_beneficiary_vault_address_check", sql`${table.beneficiaryVaultAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_extra_data_check", sql`${table.metadataExtraData} ~ '^0x([0-9A-Fa-f]{2})*$'`),
    check("token_launch_decimals_check", sql`${table.tokenDecimals} between 0 and 255`),
    check("token_launch_lp_fee_check", sql`${table.lpFeePips} between 0 and 16777215`),
    check("token_launch_tick_spacing_check", sql`${table.tickSpacing} <> 0`),
    check("token_launch_beneficiary_native_bps_check", sql`${table.beneficiaryNativeBps} between 0 and 10000`),
    check("token_launch_beneficiary_token_bps_check", sql`${table.beneficiaryTokenBps} between 0 and 10000`),
  ],
);

/**
 * User-owned parameter sets for deployments of the upstream InstantLaunchStrategy.
 * Each profile is materialized as two independently confirmed CREATE2 actions:
 * FeeSplitter first, then the strategy that binds it.
 */
export const tokenLaunchStrategyProfile = pgTable(
  "token_launch_strategy_profiles",
  {
    id: uuidv7("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientRequestId: uuid("client_request_id").notNull(),
    chainId: integer("chain_id").notNull(),
    walletAddress: text("wallet_address").notNull(),
    label: text("label").notNull(),
    feeSplits: jsonb("fee_splits_json")
      .$type<Array<{ recipient: string; nativeBps: number; tokenBps: number; useCallback: boolean }>>()
      .notNull(),
    beneficiaryVaultAddress: text("beneficiary_vault_address").notNull(),
    initialTick: integer("initial_tick").notNull(),
    sourceCommit: text("source_commit").notNull(),
    feeSplitterSalt: text("fee_splitter_salt").notNull(),
    strategySalt: text("strategy_salt").notNull(),
    feeSplitterInitCodeHash: text("fee_splitter_init_code_hash").notNull(),
    strategyInitCodeHash: text("strategy_init_code_hash").notNull(),
    predictedFeeSplitterAddress: text("predicted_fee_splitter_address").notNull(),
    predictedStrategyAddress: text("predicted_strategy_address").notNull(),
    feeSplitterIntentId: uuid("fee_splitter_intent_id").references(() => chainActionIntent.id, {
      onDelete: "restrict",
    }),
    strategyIntentId: uuid("strategy_intent_id").references(() => chainActionIntent.id, {
      onDelete: "restrict",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("token_launch_strategy_profile_request_unique").on(table.workspaceId, table.clientRequestId),
    index("token_launch_strategy_profile_workspace_idx").on(table.workspaceId, table.createdAt.desc()),
    index("token_launch_strategy_profile_strategy_idx").on(table.chainId, table.predictedStrategyAddress),
    index("token_launch_strategy_profile_splitter_intent_idx").on(table.feeSplitterIntentId),
    index("token_launch_strategy_profile_strategy_intent_idx").on(table.strategyIntentId),
    check("token_launch_strategy_profile_chain_check", sql`${table.chainId} = 4663`),
    check("token_launch_strategy_profile_wallet_check", sql`${table.walletAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_strategy_profile_vault_check", sql`${table.beneficiaryVaultAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_strategy_profile_splitter_check", sql`${table.predictedFeeSplitterAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_strategy_profile_strategy_check", sql`${table.predictedStrategyAddress} ~ '^0x[0-9A-Fa-f]{40}$'`),
    check("token_launch_strategy_profile_splitter_salt_check", sql`${table.feeSplitterSalt} ~ '^0x[0-9a-fA-F]{64}$'`),
    check("token_launch_strategy_profile_strategy_salt_check", sql`${table.strategySalt} ~ '^0x[0-9a-fA-F]{64}$'`),
  ],
);

export const tokenLaunchStateEvent = pgTable(
  "token_launch_state_events",
  {
    id: uuidv7("id").primaryKey(),
    tokenLaunchId: uuid("token_launch_id")
      .notNull()
      .references(() => tokenLaunch.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    fromStatus: tokenLaunchStatusEnum("from_status"),
    toStatus: tokenLaunchStatusEnum("to_status").notNull(),
    stateVersion: integer("state_version").notNull(),
    reasonCode: text("reason_code"),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (table) => [index("token_launch_event_launch_idx").on(table.tokenLaunchId, table.createdAt)],
);

export const tokenLaunchPool = pgTable(
  "token_launch_pools",
  {
    id: uuidv7("id").primaryKey(),
    tokenLaunchId: uuid("token_launch_id")
      .notNull()
      .references(() => tokenLaunch.id, { onDelete: "cascade" }),
    chainId: integer("chain_id").notNull(),
    poolId: text("pool_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    currency0: text("currency0").notNull(),
    currency1: text("currency1").notNull(),
    fee: integer("fee").notNull(),
    tickSpacing: integer("tick_spacing").notNull(),
    hooks: text("hooks").notNull(),
    strategy: text("strategy").notNull(),
    feeSplitter: text("fee_splitter").notNull(),
    transactionHash: text("transaction_hash").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    blockHash: text("block_hash").notNull(),
    registryId: text("registry_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("token_launch_pool_scope_unique").on(table.chainId, table.poolId),
    uniqueIndex("token_launch_pool_launch_unique").on(table.tokenLaunchId),
    index("token_launch_pool_token_idx").on(table.chainId, table.tokenAddress),
  ],
);

export const workspaceCustomToken = pgTable(
  "workspace_custom_tokens",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    sourceLaunchId: uuid("source_launch_id").references(() => tokenLaunch.id, { onDelete: "set null" }),
    addedByUserId: uuid("added_by_user_id").references(() => user.id, { onDelete: "set null" }),
    isRecent: boolean("is_recent").notNull().default(true),
    isWatchlisted: boolean("is_watchlisted").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("workspace_custom_token_scope_unique").on(table.workspaceId, table.chainId, table.tokenAddress),
    index("workspace_custom_token_recent_idx").on(table.workspaceId, table.updatedAt.desc()),
  ],
);

export const tokenLaunchMedia = pgTable(
  "token_launch_media",
  {
    id: uuidv7("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    cid: text("cid").notNull(),
    mimeType: text("mime_type").notNull(),
    byteLength: integer("byte_length").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("token_launch_media_workspace_hash_unique").on(table.workspaceId, table.sha256),
    index("token_launch_media_cid_idx").on(table.cid),
    index("token_launch_media_workspace_idx").on(table.workspaceId, table.createdAt.desc()),
  ],
);
