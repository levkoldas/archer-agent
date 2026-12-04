import { sql } from "drizzle-orm";
import {
  boolean,
  check,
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
import type { EquityBriefInput, EquityMetricKey, SourcedMetric } from "@robinhood-agent/shared";

const uuidv7 = (name: string) => uuid(name).default(sql`uuidv7()`);
const decimal = (name: string) => numeric(name, { precision: 50, scale: 18 });
const ratio = (name: string) => numeric(name, { precision: 30, scale: 12 });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

const equityCoverageTierEnum = pgEnum("equity_coverage_tier", [
  "full",
  "fundamentals_partial",
  "filings_only",
  "fund",
  "market_only",
  "unsupported",
]);
const equityFilingRegimeEnum = pgEnum("equity_filing_regime", [
  "domestic",
  "foreign_private",
  "fund",
  "private",
  "unknown",
]);
const equitySecurityTypeEnum = pgEnum("equity_security_type", [
  "common_stock",
  "preferred_stock",
  "adr",
  "etf",
  "fund",
  "unit",
  "private",
  "other",
]);
const equityIdentityStatusEnum = pgEnum("equity_identity_status", [
  "resolved",
  "review",
  "rejected",
  "unresolved",
]);
const equityContentStateEnum = pgEnum("equity_content_state", [
  "metadata_only",
  "queued",
  "available",
  "failed",
  "too_large",
]);
const equityExtractionStatusEnum = pgEnum("equity_extraction_status", [
  "pending",
  "available",
  "failed",
  "too_large",
  "unsupported",
]);
const equityPeriodicityEnum = pgEnum("equity_periodicity", ["quarter", "annual", "ttm", "instant"]);
const equityDerivationEnum = pgEnum("equity_derivation", [
  "direct",
  "ytd_difference",
  "annual_minus_quarters",
  "sum",
  "ratio",
  "manual",
]);
const equityBriefStatusEnum = pgEnum("equity_brief_status", ["queued", "generating", "available", "failed"]);

/** Shared issuer-level public data. User-private research is stored separately below. */
export const equityIssuer = pgTable(
  "equity_issuers",
  {
    id: uuidv7("id").primaryKey(),
    cik: text("cik"),
    legalName: text("legal_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    entityType: text("entity_type"),
    sic: text("sic"),
    sicDescription: text("sic_description"),
    sector: text("sector"),
    fiscalYearEnd: text("fiscal_year_end"),
    stateOfIncorporation: text("state_of_incorporation"),
    countryCode: text("country_code"),
    filingRegime: equityFilingRegimeEnum("filing_regime").notNull().default("unknown"),
    coverageTier: equityCoverageTierEnum("coverage_tier").notNull().default("market_only"),
    coverageReasons: jsonb("coverage_reasons")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    secPayloadHash: text("sec_payload_hash"),
    dataVersion: integer("data_version").notNull().default(1),
    lastSecSyncAt: timestamp("last_sec_sync_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_issuer_cik_unique")
      .on(table.cik)
      .where(sql`${table.cik} is not null`),
    index("equity_issuer_normalized_name_idx").on(table.normalizedName),
    index("equity_issuer_coverage_updated_idx").on(table.coverageTier, table.updatedAt),
    check("equity_issuer_cik_check", sql`${table.cik} is null or ${table.cik} ~ '^\\d{10}$'`),
  ],
);

export const equitySecurity = pgTable(
  "equity_securities",
  {
    id: uuidv7("id").primaryKey(),
    issuerId: uuid("issuer_id").references(() => equityIssuer.id, { onDelete: "set null" }),
    slug: text("slug").notNull(),
    securityType: equitySecurityTypeEnum("security_type").notNull().default("other"),
    displayName: text("display_name").notNull(),
    isin: text("isin"),
    figi: text("figi"),
    compositeFigi: text("composite_figi"),
    shareClassFigi: text("share_class_figi"),
    primaryTicker: text("primary_ticker"),
    primaryExchange: text("primary_exchange"),
    exchangeMic: text("exchange_mic"),
    tradingCurrency: text("trading_currency"),
    countryCode: text("country_code"),
    adrRatio: ratio("adr_ratio"),
    adrQuoteBasis: text("adr_quote_basis").notNull().default("unknown"),
    sharesBasis: text("shares_basis").notNull().default("unknown"),
    activeFrom: date("active_from"),
    activeTo: date("active_to"),
    identityStatus: equityIdentityStatusEnum("identity_status").notNull().default("unresolved"),
    dataVersion: integer("data_version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_security_slug_unique").on(table.slug),
    uniqueIndex("equity_security_isin_unique")
      .on(table.isin)
      .where(sql`${table.isin} is not null`),
    index("equity_security_figi_idx").on(table.figi),
    index("equity_security_composite_figi_idx").on(table.compositeFigi),
    index("equity_security_ticker_mic_idx").on(table.primaryTicker, table.exchangeMic),
    index("equity_security_issuer_idx").on(table.issuerId),
    check("equity_security_isin_check", sql`${table.isin} is null or ${table.isin} ~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$'`),
    check("equity_security_adr_ratio_check", sql`${table.adrRatio} is null or ${table.adrRatio} > 0`),
    check("equity_security_adr_quote_basis_check", sql`${table.adrQuoteBasis} in ('adr', 'ordinary', 'unknown')`),
    check(
      "equity_security_shares_basis_check",
      sql`${table.sharesBasis} in ('security_class', 'issuer_total', 'adr', 'ordinary', 'unknown')`,
    ),
  ],
);

/** Project-owned comparable-company curation. Null security IDs make the
 * relationship issuer-wide; populated security IDs narrow it to one listed
 * class without replacing the public SIC/sector fallback algorithm. */
export const equityPeerOverride = pgTable(
  "equity_peer_overrides",
  {
    id: uuidv7("id").primaryKey(),
    targetIssuerId: uuid("target_issuer_id")
      .notNull()
      .references(() => equityIssuer.id, { onDelete: "cascade" }),
    targetSecurityId: uuid("target_security_id").references(() => equitySecurity.id, { onDelete: "cascade" }),
    peerIssuerId: uuid("peer_issuer_id")
      .notNull()
      .references(() => equityIssuer.id, { onDelete: "cascade" }),
    peerSecurityId: uuid("peer_security_id").references(() => equitySecurity.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    priority: integer("priority").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_peer_override_scope_unique").on(
      table.targetIssuerId,
      sql`coalesce(${table.targetSecurityId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      table.peerIssuerId,
      sql`coalesce(${table.peerSecurityId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index("equity_peer_override_target_idx").on(
      table.targetIssuerId,
      table.targetSecurityId,
      table.active,
      table.priority,
    ),
    check(
      "equity_peer_override_distinct_check",
      sql`${table.targetIssuerId} <> ${table.peerIssuerId} or ${table.targetSecurityId} is distinct from ${table.peerSecurityId}`,
    ),
  ],
);

export const equitySecurityAlias = pgTable(
  "equity_security_aliases",
  {
    id: uuidv7("id").primaryKey(),
    securityId: uuid("security_id")
      .notNull()
      .references(() => equitySecurity.id, { onDelete: "cascade" }),
    aliasType: text("alias_type").notNull(),
    value: text("value").notNull(),
    normalizedValue: text("normalized_value").notNull(),
    source: text("source").notNull(),
    validFrom: date("valid_from"),
    validTo: date("valid_to"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("equity_security_alias_scope_unique").on(
      table.securityId,
      table.aliasType,
      table.normalizedValue,
      table.source,
    ),
    index("equity_security_alias_search_idx").on(table.normalizedValue),
  ],
);

export const equityTokenSecurityLink = pgTable(
  "equity_token_security_links",
  {
    id: uuidv7("id").primaryKey(),
    chainId: integer("chain_id").notNull(),
    tokenAddress: text("token_address").notNull(),
    rhjAssetId: text("rhj_asset_id"),
    securityId: uuid("security_id").references(() => equitySecurity.id, { onDelete: "set null" }),
    resolutionMethod: text("resolution_method"),
    confidence: numeric("confidence", { precision: 6, scale: 5 }),
    status: equityIdentityStatusEnum("status").notNull().default("unresolved"),
    locked: boolean("locked").notNull().default(false),
    evidence: jsonb("evidence")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_token_link_scope_unique").on(table.chainId, table.tokenAddress),
    uniqueIndex("equity_token_link_rhj_asset_chain_unique")
      .on(table.rhjAssetId, table.chainId)
      .where(sql`${table.rhjAssetId} is not null`),
    index("equity_token_link_security_idx").on(table.securityId),
    index("equity_token_link_status_idx").on(table.status, table.updatedAt),
    check("equity_token_link_address_check", sql`${table.tokenAddress} ~ '^0x[0-9a-f]{40}$'`),
    check(
      "equity_token_link_confidence_check",
      sql`${table.confidence} is null or (${table.confidence} >= 0 and ${table.confidence} <= 1)`,
    ),
  ],
);

export const equityIdentityCandidate = pgTable(
  "equity_identity_candidates",
  {
    id: uuidv7("id").primaryKey(),
    tokenLinkId: uuid("token_link_id")
      .notNull()
      .references(() => equityTokenSecurityLink.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerSecurityId: text("provider_security_id"),
    candidate: jsonb("candidate").$type<Record<string, unknown>>().notNull(),
    score: numeric("score", { precision: 6, scale: 5 }).notNull(),
    scoreComponents: jsonb("score_components").$type<Record<string, number>>().notNull(),
    contradictions: jsonb("contradictions")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    reviewStatus: text("review_status").notNull().default("pending"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("equity_identity_candidate_link_score_idx").on(table.tokenLinkId, table.score)],
);

/** Append-only identity resolution history. The mutable link/override rows are
 * the current policy state; this table preserves every automated and manual
 * decision with its before/after state and evidence. */
export const equityIdentityDecision = pgTable(
  "equity_identity_decisions",
  {
    id: uuidv7("id").primaryKey(),
    tokenLinkId: uuid("token_link_id")
      .notNull()
      .references(() => equityTokenSecurityLink.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => equityIdentityCandidate.id, { onDelete: "set null" }),
    securityId: uuid("security_id").references(() => equitySecurity.id, { onDelete: "set null" }),
    decision: text("decision").notNull(),
    actor: text("actor").notNull(),
    reason: text("reason").notNull(),
    priorState: jsonb("prior_state").$type<Record<string, unknown>>().notNull(),
    nextState: jsonb("next_state").$type<Record<string, unknown>>().notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("equity_identity_decision_link_created_idx").on(table.tokenLinkId, table.createdAt)],
);

export const equityIdentityOverride = pgTable(
  "equity_identity_overrides",
  {
    id: uuidv7("id").primaryKey(),
    rhjAssetId: text("rhj_asset_id"),
    chainId: integer("chain_id"),
    tokenAddress: text("token_address"),
    securityId: uuid("security_id").references(() => equitySecurity.id, { onDelete: "restrict" }),
    override: jsonb("override").$type<Record<string, unknown>>().notNull(),
    reason: text("reason").notNull(),
    locked: boolean("locked").notNull().default(true),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_identity_override_rhj_unique")
      .on(table.rhjAssetId)
      .where(sql`${table.rhjAssetId} is not null`),
    uniqueIndex("equity_identity_override_token_unique")
      .on(table.chainId, table.tokenAddress)
      .where(sql`${table.chainId} is not null and ${table.tokenAddress} is not null`),
    check(
      "equity_identity_override_locator_check",
      sql`${table.rhjAssetId} is not null or (${table.chainId} is not null and ${table.tokenAddress} is not null)`,
    ),
    check(
      "equity_identity_override_deployment_pair_check",
      sql`(${table.chainId} is null) = (${table.tokenAddress} is null)`,
    ),
  ],
);

export const equitySecTicker = pgTable(
  "equity_sec_tickers",
  {
    cik: text("cik").notNull(),
    ticker: text("ticker").notNull(),
    exchange: text("exchange"),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    sourceHash: text("source_hash").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.cik, table.ticker] }),
    index("equity_sec_ticker_search_idx").on(table.ticker, table.normalizedName),
  ],
);

export const equityFiling = pgTable(
  "equity_filings",
  {
    id: uuidv7("id").primaryKey(),
    issuerId: uuid("issuer_id")
      .notNull()
      .references(() => equityIssuer.id, { onDelete: "cascade" }),
    accessionNumber: text("accession_number").notNull(),
    displayAccession: text("display_accession").notNull(),
    form: text("form").notNull(),
    baseForm: text("base_form").notNull(),
    amendment: boolean("amendment").notNull().default(false),
    category: text("category").notNull().default("other"),
    filedDate: date("filed_date").notNull(),
    reportDate: date("report_date"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    primaryDocument: text("primary_document"),
    documentManifest: jsonb("document_manifest").$type<unknown>(),
    fileNumber: text("file_number"),
    filmNumber: text("film_number"),
    items: jsonb("items")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    inlineXbrl: boolean("inline_xbrl").notNull().default(false),
    sourceUrl: text("source_url").notNull(),
    archivePath: text("archive_path").notNull(),
    metadataHash: text("metadata_hash").notNull(),
    contentHash: text("content_hash"),
    contentState: equityContentStateEnum("content_state").notNull().default("metadata_only"),
    sourceRetrievedAt: timestamp("source_retrieved_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_filing_issuer_accession_unique").on(table.issuerId, table.accessionNumber),
    index("equity_filing_issuer_filed_idx").on(table.issuerId, table.filedDate),
    index("equity_filing_issuer_form_report_idx").on(table.issuerId, table.form, table.reportDate),
    index("equity_filing_accepted_idx").on(table.acceptedAt),
    index("equity_filing_content_state_idx").on(table.contentState),
  ],
);

export const equityFilingDocument = pgTable(
  "equity_filing_documents",
  {
    id: uuidv7("id").primaryKey(),
    filingId: uuid("filing_id")
      .notNull()
      .references(() => equityFiling.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    filename: text("filename").notNull(),
    documentType: text("document_type"),
    description: text("description"),
    sourceUrl: text("source_url").notNull(),
    byteSize: integer("byte_size"),
    mimeType: text("mime_type"),
    contentHash: text("content_hash"),
    storageKey: text("storage_key"),
    compressedText: text("compressed_text"),
    sanitizedText: text("sanitized_text"),
    extractionStatus: equityExtractionStatusEnum("extraction_status").notNull().default("pending"),
    extractionVersion: text("extraction_version"),
    extractionError: text("extraction_error"),
    retrievedAt: timestamp("retrieved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_filing_document_scope_unique").on(table.filingId, table.sequence, table.filename),
    index("equity_filing_document_hash_idx").on(table.contentHash),
    index("equity_filing_document_extraction_status_idx").on(table.filingId, table.extractionStatus),
    // 15-min content-repair scan filters on extraction_status alone and
    // orders by updated_at; the (filing_id, extraction_status) index cannot
    // serve it, so this partial index keeps the scan off a full table read.
    index("equity_filing_document_repair_idx")
      .on(table.extractionStatus, table.updatedAt)
      .where(sql`${table.extractionStatus} = 'pending' or ${table.extractionStatus} = 'available'`),
  ],
);

export const equityDocumentChunk = pgTable(
  "equity_document_chunks",
  {
    id: uuidv7("id").primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => equityFilingDocument.id, { onDelete: "cascade" }),
    issuerId: uuid("issuer_id")
      .notNull()
      .references(() => equityIssuer.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    headingPath: jsonb("heading_path")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    characterStart: integer("character_start").notNull(),
    characterEnd: integer("character_end").notNull(),
    normalizedText: text("normalized_text").notNull(),
    sourceAnchor: jsonb("source_anchor")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    chunkerVersion: text("chunker_version").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("equity_document_chunk_ordinal_unique").on(table.documentId, table.ordinal, table.chunkerVersion),
    index("equity_document_chunk_issuer_idx").on(table.issuerId, table.createdAt),
    // FTS over document chunks: backing the searchFilingChunks rank query so
    // it filters on the index instead of computing to_tsvector per row.
    index("equity_document_chunk_fts_idx").using(
      "gin",
      sql`to_tsvector('english', ${table.normalizedText})`,
    ),
  ],
);

export const equityXbrlFact = pgTable(
  "equity_xbrl_facts",
  {
    id: uuidv7("id").primaryKey(),
    issuerId: uuid("issuer_id")
      .notNull()
      .references(() => equityIssuer.id, { onDelete: "cascade" }),
    taxonomy: text("taxonomy").notNull(),
    concept: text("concept").notNull(),
    value: decimal("value").notNull(),
    unit: text("unit").notNull(),
    periodStart: date("period_start"),
    periodEnd: date("period_end").notNull(),
    instant: boolean("instant").notNull().default(false),
    fiscalYear: integer("fiscal_year"),
    fiscalPeriod: text("fiscal_period"),
    form: text("form"),
    frame: text("frame"),
    accessionNumber: text("accession_number"),
    filedDate: date("filed_date"),
    sourcePayloadHash: text("source_payload_hash").notNull(),
    segment: jsonb("segment").$type<Record<string, unknown>>(),
    segmentHash: text("segment_hash").notNull().default("none"),
    qualityFlags: jsonb("quality_flags")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("equity_xbrl_fact_source_unique").on(
      table.issuerId,
      table.taxonomy,
      table.concept,
      table.unit,
      sql`coalesce(${table.periodStart}, date '0001-01-01')`,
      table.periodEnd,
      table.instant,
      sql`coalesce(${table.fiscalYear}, -1)`,
      sql`coalesce(${table.fiscalPeriod}, '')`,
      sql`coalesce(${table.form}, '')`,
      sql`coalesce(${table.accessionNumber}, '')`,
      sql`coalesce(${table.frame}, '')`,
      table.segmentHash,
      table.value,
      table.sourcePayloadHash,
    ),
    index("equity_xbrl_fact_concept_period_idx").on(table.issuerId, table.concept, table.periodEnd),
    index("equity_xbrl_fact_payload_created_idx").on(table.issuerId, table.sourcePayloadHash, table.createdAt),
  ],
);

export const equityNormalizationDiagnostic = pgTable(
  "equity_normalization_diagnostics",
  {
    id: uuidv7("id").primaryKey(),
    issuerId: uuid("issuer_id")
      .notNull()
      .references(() => equityIssuer.id, { onDelete: "cascade" }),
    normalizerVersion: text("normalizer_version").notNull(),
    sourcePayloadHash: text("source_payload_hash").notNull(),
    metricKey: text("metric_key").notNull(),
    candidate: jsonb("candidate").$type<Record<string, unknown>>().notNull(),
    score: numeric("score", { precision: 12, scale: 5 }).notNull(),
    selected: boolean("selected").notNull().default(false),
    qualityFlags: jsonb("quality_flags")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    rejectedReasons: jsonb("rejected_reasons")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (table) => [
    index("equity_normalization_diagnostic_issuer_version_idx").on(
      table.issuerId,
      table.normalizerVersion,
      table.metricKey,
    ),
  ],
);

export const equityFinancialObservation = pgTable(
  "equity_financial_observations",
  {
    id: uuidv7("id").primaryKey(),
    issuerId: uuid("issuer_id")
      .notNull()
      .references(() => equityIssuer.id, { onDelete: "cascade" }),
    metricKey: text("metric_key").notNull(),
    periodStart: date("period_start"),
    periodEnd: date("period_end").notNull(),
    fiscalYear: integer("fiscal_year"),
    fiscalPeriod: text("fiscal_period"),
    periodicity: equityPeriodicityEnum("periodicity").notNull(),
    value: decimal("value").notNull(),
    unit: text("unit").notNull(),
    currency: text("currency"),
    derivation: equityDerivationEnum("derivation").notNull(),
    sourceFactIds: jsonb("source_fact_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    accessionNumbers: jsonb("accession_numbers")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    qualityFlags: jsonb("quality_flags")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    confidence: numeric("confidence", { precision: 6, scale: 5 }).notNull(),
    normalizerVersion: text("normalizer_version").notNull(),
    current: boolean("current").notNull().default(true),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    filedAt: date("filed_at"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("equity_observation_current_unique")
      .on(table.issuerId, table.metricKey, table.periodicity, table.periodEnd, table.unit, table.normalizerVersion)
      .where(sql`${table.current} = true`),
    index("equity_observation_series_idx").on(table.issuerId, table.metricKey, table.periodicity, table.periodEnd),
  ],
);

export const equityMetricSnapshot = pgTable(
  "equity_metric_snapshots",
  {
    id: uuidv7("id").primaryKey(),
    securityId: uuid("security_id")
      .notNull()
      .references(() => equitySecurity.id, { onDelete: "cascade" }),
    issuerId: uuid("issuer_id").references(() => equityIssuer.id, { onDelete: "set null" }),
    asOf: timestamp("as_of", { withTimezone: true }).notNull(),
    snapshotDate: date("snapshot_date").notNull(),
    referenceQuoteValue: decimal("reference_quote_value"),
    referenceQuoteCurrency: text("reference_quote_currency"),
    referenceQuoteSource: text("reference_quote_source"),
    referenceQuoteAt: timestamp("reference_quote_at", { withTimezone: true }),
    tokenReferenceValue: decimal("token_reference_value"),
    tokenReferenceCurrency: text("token_reference_currency"),
    tokenReferenceAt: timestamp("token_reference_at", { withTimezone: true }),
    tokenMarketValue: decimal("token_market_value"),
    tokenMarketQuoteCurrency: text("token_market_quote_currency"),
    tokenMarketAt: timestamp("token_market_at", { withTimezone: true }),
    tokenMarketStatus: text("token_market_status"),
    tokenMarketPairId: text("token_market_pair_id"),
    tokenSpreadToReferencePct: ratio("token_spread_to_reference_pct"),
    tokenLiquidityUsd: decimal("token_liquidity_usd"),
    tokenVolume24hUsd: decimal("token_volume_24h_usd"),
    sharesValue: decimal("shares_value"),
    sharesSourceId: text("shares_source_id"),
    sharesAsOf: date("shares_as_of"),
    fxValue: ratio("fx_value"),
    fxSourceId: text("fx_source_id"),
    marketCap: decimal("market_cap"),
    enterpriseValue: decimal("enterprise_value"),
    revenueGrowthTtm: ratio("revenue_growth_ttm"),
    grossMargin: ratio("gross_margin"),
    operatingMargin: ratio("operating_margin"),
    netMargin: ratio("net_margin"),
    fcfMargin: ratio("fcf_margin"),
    currentRatio: ratio("current_ratio"),
    debtToEquity: ratio("debt_to_equity"),
    roa: ratio("roa"),
    roe: ratio("roe"),
    roic: ratio("roic"),
    pe: ratio("pe"),
    ps: ratio("ps"),
    pb: ratio("pb"),
    evSales: ratio("ev_sales"),
    evOperatingIncome: ratio("ev_operating_income"),
    fcfYield: ratio("fcf_yield"),
    earningsYield: ratio("earnings_yield"),
    additionalMetrics: jsonb("additional_metrics")
      .$type<Record<string, string | null>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    metricDetails: jsonb("metric_details")
      .$type<Partial<Record<EquityMetricKey, SourcedMetric>>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    warnings: jsonb("warnings")
      .$type<Array<{ code: string; message: string }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    sourceRefs: jsonb("source_refs")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    calculatorVersion: text("calculator_version").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("equity_metric_snapshot_daily_unique").on(
      table.securityId,
      table.snapshotDate,
      table.calculatorVersion,
    ),
    index("equity_metric_snapshot_screen_idx").on(table.snapshotDate, table.marketCap, table.revenueGrowthTtm),
    check(
      "equity_metric_snapshot_token_market_status_check",
      sql`${table.tokenMarketStatus} is null or ${table.tokenMarketStatus} in ('initializing', 'active', 'stale', 'no_pair', 'unavailable')`,
    ),
  ],
);

export const equityEvent = pgTable(
  "equity_events",
  {
    id: uuidv7("id").primaryKey(),
    issuerId: uuid("issuer_id").references(() => equityIssuer.id, { onDelete: "cascade" }),
    securityId: uuid("security_id").references(() => equitySecurity.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    announcedAt: timestamp("announced_at", { withTimezone: true }),
    effectiveAt: timestamp("effective_at", { withTimezone: true }),
    title: text("title").notNull(),
    summary: text("summary"),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    confidence: numeric("confidence", { precision: 6, scale: 5 }).notNull().default("1"),
    estimated: boolean("estimated").notNull().default(false),
    sourceFilingId: uuid("source_filing_id").references(() => equityFiling.id, { onDelete: "set null" }),
    sourceDocumentId: uuid("source_document_id").references(() => equityFilingDocument.id, { onDelete: "set null" }),
    deduplicationKey: text("deduplication_key").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_event_dedup_unique").on(table.deduplicationKey),
    index("equity_event_security_time_idx").on(table.securityId, table.occurredAt),
    index("equity_event_issuer_time_idx").on(table.issuerId, table.occurredAt),
  ],
);

export const equitySyncState = pgTable(
  "equity_sync_state",
  {
    provider: text("provider").notNull(),
    resourceType: text("resource_type").notNull(),
    entityId: text("entity_id").notNull(),
    etag: text("etag"),
    lastModified: text("last_modified"),
    contentHash: text("content_hash"),
    cursor: text("cursor"),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastChangeAt: timestamp("last_change_at", { withTimezone: true }),
    nextDueAt: timestamp("next_due_at", { withTimezone: true }),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastErrorCategory: text("last_error_category"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.resourceType, table.entityId] }),
    index("equity_sync_due_idx").on(table.provider, table.resourceType, table.nextDueAt),
  ],
);

export const equityIngestionOutbox = pgTable(
  "equity_ingestion_outbox",
  {
    id: uuidv7("id").primaryKey(),
    eventType: text("event_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastError: text("last_error"),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_ingestion_outbox_idempotency_unique").on(table.idempotencyKey),
    index("equity_ingestion_outbox_pending_idx").on(table.status, table.availableAt),
  ],
);

export const equityFxRate = pgTable(
  "equity_fx_rates",
  {
    baseCurrency: text("base_currency").notNull(),
    quoteCurrency: text("quote_currency").notNull(),
    asOf: date("as_of").notNull(),
    value: ratio("value").notNull(),
    provider: text("provider").notNull().default("ecb"),
    sourceHash: text("source_hash").notNull(),
    retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.baseCurrency, table.quoteCurrency, table.asOf] })],
);

export const equityWatchlist = pgTable(
  "equity_watchlists",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("equity_watchlist_user_name_unique").on(table.userId, table.name)],
);

export const equityWatchlistItem = pgTable(
  "equity_watchlist_items",
  {
    watchlistId: uuid("watchlist_id")
      .notNull()
      .references(() => equityWatchlist.id, { onDelete: "cascade" }),
    securityId: uuid("security_id")
      .notNull()
      .references(() => equitySecurity.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.watchlistId, table.securityId] }),
    index("equity_watchlist_item_order_idx").on(table.watchlistId, table.sortOrder),
  ],
);

export const equitySavedScreen = pgTable(
  "equity_saved_screens",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    screen: jsonb("screen").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("equity_saved_screen_user_name_unique").on(table.userId, table.name)],
);

export const equityNote = pgTable(
  "equity_notes",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    securityId: uuid("security_id")
      .notNull()
      .references(() => equitySecurity.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    sourceIds: jsonb("source_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    chunkIds: jsonb("chunk_ids")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("equity_note_user_security_idx").on(table.userId, table.securityId, table.updatedAt)],
);

export const equityResearchBrief = pgTable(
  "equity_research_briefs",
  {
    id: uuidv7("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    securityId: uuid("security_id")
      .notNull()
      .references(() => equitySecurity.id, { onDelete: "cascade" }),
    inputDataHash: text("input_data_hash").notNull(),
    promptVersion: text("prompt_version").notNull(),
    kind: text("kind").notNull(),
    status: equityBriefStatusEnum("status").notNull().default("queued"),
    generationId: uuidv7("generation_id").notNull(),
    dataCutoff: timestamp("data_cutoff", { withTimezone: true }).notNull(),
    modelProvider: text("model_provider"),
    modelAlias: text("model_alias"),
    modelId: text("model_id"),
    inputBundle: jsonb("input_bundle").$type<EquityBriefInput>(),
    sections: jsonb("sections")
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    failureCode: text("failure_code"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("equity_brief_cache_unique").on(
      table.userId,
      table.securityId,
      table.inputDataHash,
      table.promptVersion,
    ),
    index("equity_brief_user_created_idx").on(table.userId, table.createdAt),
    index("equity_brief_pending_idx")
      .on(table.updatedAt, table.id)
      .where(sql`${table.kind} = 'generated' and ${table.status} in ('queued', 'generating')`),
  ],
);

export const equityPopularity = pgTable(
  "equity_popularity",
  {
    securityId: uuid("security_id")
      .primaryKey()
      .references(() => equitySecurity.id, { onDelete: "cascade" }),
    viewCount: integer("view_count").notNull().default(0),
    uniqueViewerCount: integer("unique_viewer_count").notNull().default(0),
    watchlistCount: integer("watchlist_count").notNull().default(0),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    hotUntil: timestamp("hot_until", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("equity_popularity_hot_idx").on(table.watchlistCount, table.hotUntil, table.lastViewedAt),
    check("equity_popularity_watchlist_count_check", sql`${table.watchlistCount} >= 0`),
  ],
);

export const equityPopularityViewer = pgTable(
  "equity_popularity_viewers",
  {
    securityId: uuid("security_id")
      .notNull()
      .references(() => equitySecurity.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.securityId, table.userId] })],
);

// Export enum definitions so Drizzle Kit retains them in generated snapshots.
export {
  equityBriefStatusEnum,
  equityContentStateEnum,
  equityCoverageTierEnum,
  equityDerivationEnum,
  equityExtractionStatusEnum,
  equityFilingRegimeEnum,
  equityIdentityStatusEnum,
  equityPeriodicityEnum,
  equitySecurityTypeEnum,
};
