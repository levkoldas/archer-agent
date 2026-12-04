import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  AnalysisInput,
  AnalysisSnapshot,
  AnalysisEvidence,
  AnalysisRow,
  AnalysisTarget,
  AnalysisModule,
  AnalysisStatus,
  AnalysisFund,
} from "@robinhood-agent/shared";
import { user } from "./auth.js";

const id = () =>
  uuid("id")
    .primaryKey()
    .default(sql`uuidv7()`);
const created = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const time = (name: string) => timestamp(name, { withTimezone: true });

export const tokenAnalysisRun = pgTable(
  "token_analysis_runs",
  {
    id: id(),
    address: text("address").notNull(),
    chainId: integer("chain_id").notNull().default(4663),
    input: jsonb("input").$type<AnalysisInput>().notNull(),
    configFingerprint: text("config_fingerprint").notNull(),
    status: text("status").$type<AnalysisStatus>().notNull().default("queued"),
    stateVersion: integer("state_version").notNull().default(0),
    leaseUntil: time("lease_until"),
    deadline: time("deadline"),
    startedAt: time("started_at"),
    completedAt: time("completed_at"),
    createdAt: created(),
    latestRevision: integer("latest_revision").notNull().default(0),
    dataValidity: text("data_validity").notNull().default("valid"),
    replacementRunId: uuid("replacement_run_id"),
    anchorBlock: numeric("anchor_block", { precision: 78, scale: 0 }),
    anchorHash: text("anchor_hash"),
    failureCode: text("failure_code"),
  },
  (t) => [
    index("ta_run_target_time_idx").on(t.chainId, t.address, t.createdAt),
    index("ta_run_deadline_idx").on(t.status, t.deadline),
    check("ta_run_chain", sql`${t.chainId} = 4663`),
  ],
);
export const tokenAnalysisRunKey = pgTable("token_analysis_run_keys", {
  key: text("key").primaryKey(),
  runId: uuid("run_id")
    .notNull()
    .references(() => tokenAnalysisRun.id, { onDelete: "cascade" }),
  expiresAt: time("expires_at").notNull(),
  revision: integer("revision").notNull().default(1),
});
export const tokenAnalysisRequest = pgTable(
  "token_analysis_requests",
  {
    id: id(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => tokenAnalysisRun.id, { onDelete: "restrict" }),
    address: text("address").notNull(),
    input: jsonb("input").$type<AnalysisInput>().notNull(),
    inputHash: text("input_hash").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    latestRevision: integer("latest_revision").notNull().default(0),
    createdAt: created(),
    cancelledAt: time("cancelled_at"),
    deletedAt: time("deleted_at"),
    supersedesAnalysisId: uuid("supersedes_analysis_id"),
  },
  (t) => [
    uniqueIndex("ta_request_idempotency_idx").on(t.workspaceId, t.idempotencyKey),
    index("ta_request_history_idx").on(t.workspaceId, t.createdAt, t.id),
    index("ta_request_run_idx").on(t.runId),
    uniqueIndex("ta_request_run_owner_idx").on(t.id, t.runId),
  ],
);
export const tokenAnalysisModule = pgTable(
  "token_analysis_modules",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => tokenAnalysisRun.id, { onDelete: "cascade" }),
    moduleId: text("module_id").$type<AnalysisModule>().notNull(),
    collectorVersion: text("collector_version").notNull().default("1"),
    stateVersion: integer("state_version").notNull().default(0),
    status: text("status").notNull().default("queued"),
    attempt: integer("attempt").notNull().default(0),
    leaseUntil: time("lease_until"),
    reasonCode: text("reason_code"),
    resultHash: text("result_hash"),
    progress: jsonb("progress")
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.moduleId, t.collectorVersion] }),
    index("ta_module_lease_idx").on(t.status, t.leaseUntil),
  ],
);
export const tokenAnalysisEvidence = pgTable(
  "token_analysis_evidence",
  {
    id: id(),
    runId: uuid("run_id")
      .notNull()
      .references(() => tokenAnalysisRun.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").references(() => tokenAnalysisRequest.id, { onDelete: "cascade" }),
    evidenceId: text("evidence_id").notNull(),
    scope: text("scope").notNull(),
    body: jsonb("body").$type<AnalysisEvidence>().notNull(),
    storageRef: text("storage_ref"),
    expiresAt: time("expires_at").notNull(),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("ta_evidence_run_id_idx").on(t.runId, t.evidenceId),
    index("ta_evidence_expiry_idx").on(t.expiresAt),
    check(
      "ta_evidence_scope",
      sql`(${t.scope} = 'public' AND ${t.requestId} IS NULL) OR (${t.scope} = 'workspace' AND ${t.requestId} IS NOT NULL)`,
    ),
  ],
);
export const tokenAnalysisReportRevision = pgTable(
  "token_analysis_report_revisions",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => tokenAnalysisRun.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    snapshotHash: text("snapshot_hash").notNull(),
    body: jsonb("body").$type<AnalysisSnapshot>().notNull(),
    publishedAt: time("published_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.revision] })],
);
export const tokenAnalysisPrivateRevision = pgTable(
  "token_analysis_private_revisions",
  {
    id: id(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => tokenAnalysisRequest.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    body: jsonb("body")
      .$type<{ target: Partial<AnalysisTarget>; rows: AnalysisRow[]; evidence: AnalysisEvidence[] }>()
      .notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("ta_private_revision_idx").on(t.requestId, t.revision),
    uniqueIndex("ta_private_owner_idx").on(t.id, t.requestId),
  ],
);
export const tokenAnalysisRequestRevision = pgTable(
  "token_analysis_request_revisions",
  {
    requestId: uuid("request_id")
      .notNull()
      .references(() => tokenAnalysisRequest.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    runId: uuid("run_id")
      .notNull()
      .references(() => tokenAnalysisRun.id, { onDelete: "restrict" }),
    publicRevision: integer("public_revision").notNull(),
    privateRevisionId: uuid("private_revision_id").references(() => tokenAnalysisPrivateRevision.id, {
      onDelete: "cascade",
    }),
    projectionHash: text("projection_hash").notNull(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.revision] }),
    uniqueIndex("ta_binding_hash_idx").on(t.requestId, t.projectionHash),
    foreignKey({
      name: "ta_binding_request_run_fk",
      columns: [t.requestId, t.runId],
      foreignColumns: [tokenAnalysisRequest.id, tokenAnalysisRequest.runId],
    }),
    foreignKey({
      name: "ta_binding_public_fk",
      columns: [t.runId, t.publicRevision],
      foreignColumns: [tokenAnalysisReportRevision.runId, tokenAnalysisReportRevision.revision],
    }),
    foreignKey({
      name: "ta_binding_private_owner_fk",
      columns: [t.privateRevisionId, t.requestId],
      foreignColumns: [tokenAnalysisPrivateRevision.id, tokenAnalysisPrivateRevision.requestId],
    }),
  ],
);
export const tokenAnalysisIndexCursor = pgTable(
  "token_analysis_index_cursors",
  {
    streamId: text("stream_id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    address: text("address").notNull(),
    indexType: text("index_type").notNull(),
    fromBlock: numeric("from_block", { precision: 78, scale: 0 }).notNull(),
    lastBlock: numeric("last_block", { precision: 78, scale: 0 }).notNull(),
    lastHash: text("last_hash").notNull(),
    stateVersion: integer("state_version").notNull().default(1),
    coverage: jsonb("coverage").notNull(),
    continuation: jsonb("continuation"),
    touchedAt: time("touched_at").notNull().defaultNow(),
  },
  (t) => [index("ta_cursor_activity_idx").on(t.touchedAt)],
);
export const tokenAnalysisEvent = pgTable(
  "token_analysis_events",
  {
    id: id(),
    chainId: integer("chain_id").notNull(),
    address: text("address").notNull(),
    blockNumber: numeric("block_number", { precision: 78, scale: 0 }).notNull(),
    blockHash: text("block_hash").notNull(),
    transactionHash: text("transaction_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    timestamp: time("timestamp").notNull(),
    canonical: boolean("canonical").notNull().default(true),
    body: jsonb("body").$type<AnalysisRow>().notNull(),
  },
  (t) => [
    uniqueIndex("ta_event_identity_idx").on(t.chainId, t.blockHash, t.transactionHash, t.logIndex),
    index("ta_event_token_time_idx").on(t.chainId, t.address, t.timestamp, t.id),
  ],
);
export const tokenAnalysisHolderSnapshot = pgTable(
  "token_analysis_holder_snapshots",
  {
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    blockHash: text("block_hash").notNull(),
    blockNumber: numeric("block_number", { precision: 78, scale: 0 }).notNull(),
    address: text("address").notNull(),
    balanceRaw: numeric("balance_raw", { precision: 78, scale: 0 }).notNull(),
    body: jsonb("body").$type<AnalysisRow>().notNull(),
    completenessVersion: text("completeness_version").notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.chainId, t.tokenAddress, t.blockHash, t.address] })],
);
export const tokenAnalysisSeries = pgTable("token_analysis_series", {
  id: text("id").primaryKey(),
  chainId: integer("chain_id").notNull(),
  address: text("address").notNull(),
  venue: text("venue").notNull(),
  currency: text("currency").notNull(),
  basis: text("basis").notNull(),
  samplingMethod: text("sampling_method").notNull(),
  intervalSeconds: integer("interval_seconds").notNull(),
  adjustmentVersion: text("adjustment_version").notNull(),
  coverage: jsonb("coverage").notNull(),
  createdAt: created(),
});
export const tokenAnalysisCandle = pgTable(
  "token_analysis_candles",
  {
    seriesId: text("series_id")
      .notNull()
      .references(() => tokenAnalysisSeries.id, { onDelete: "cascade" }),
    bucket: time("bucket").notNull(),
    sourceRevision: text("source_revision").notNull(),
    open: numeric("open").notNull(),
    high: numeric("high"),
    low: numeric("low"),
    close: numeric("close").notNull(),
    volume: numeric("volume"),
    complete: boolean("complete").notNull(),
    canonical: boolean("canonical").notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.seriesId, t.bucket, t.sourceRevision] })],
);
export const tokenAnalysisDocument = pgTable(
  "token_analysis_documents",
  {
    id: id(),
    chainId: integer("chain_id").notNull(),
    address: text("address").notNull(),
    requestId: uuid("request_id").references(() => tokenAnalysisRequest.id, { onDelete: "cascade" }),
    sourceUrl: text("source_url").notNull(),
    contentHash: text("content_hash").notNull(),
    documentType: text("document_type").notNull(),
    verifiedBinding: boolean("verified_binding").notNull(),
    body: jsonb("body").$type<AnalysisRow>().notNull(),
    storageRef: text("storage_ref"),
    expiresAt: time("expires_at"),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("ta_document_binding_idx").on(t.chainId, t.address, t.sourceUrl, t.contentHash),
    index("ta_document_expiry_idx").on(t.expiresAt),
  ],
);

export const tokenAnalysisFundSnapshot = pgTable(
  "token_analysis_fund_snapshots",
  {
    id: text("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    address: text("address").notNull(),
    asOf: time("as_of").notNull(),
    currency: text("currency").notNull(),
    nav: numeric("nav"),
    aum: numeric("aum"),
    expenseRatioPct: numeric("expense_ratio_pct"),
    body: jsonb("body").$type<AnalysisFund>().notNull(),
    createdAt: created(),
  },
  (t) => [index("ta_fund_target_time_idx").on(t.chainId, t.address, t.asOf)],
);
