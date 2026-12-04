import { EMPTY_COMPANY_FACTS_SYNC_VERSION, FILING_DOCUMENT_PROCESSING_VERSION } from "@robinhood-agent/equity-research";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  computeCoverage,
  EquityResearchError,
  equityMetricApplicable,
  identityCandidateSchema,
  issuerApplicability,
  normalizeIssuerName,
  sanitizeResearchNote,
  scoredIdentityCandidateSchema,
  securitySlug,
  sectorForSic,
  type DocumentChunkUpsert,
  type EquityResearchRepository,
  type FilingDocumentUpsert,
  type FilingListQuery,
  type FilingUpsert,
  type FinancialObservationUpsert,
  type IdentityCandidate,
  type IdentityOverride,
  type IdentityResolution,
  type IngestionOutboxRow,
  type IssuerSyncTarget,
  type MetricSnapshotUpsert,
  type NormalizationDiagnostic,
  type PersistedIdentityResolution,
  type ProviderSyncState,
  type SecTickerRow,
  type StoredEquityBrief,
  type TokenIdentitySubject,
  type XbrlFactUpsert,
} from "@robinhood-agent/equity-research";
import {
  equityBriefSchema,
  equityIdentityReviewCandidateSchema,
  equityMetricKeySchema,
  equityQualityFlagSchema,
  equityScreenSchema,
  sourcedMetricSchema,
  type EquityBrief,
  type EquityBriefInput,
  type EquityCompareInput,
  type EquityComparison,
  type EquityCoverageSummary,
  type EquityEvent,
  type EquityFiling,
  type EquityFilingDocument,
  type EquityFinancialObservation,
  type EquityFinancials,
  type EquityMetricKey,
  type EquityOperationsSnapshot,
  type EquityPeer,
  type EquityQualityFlag,
  type EquityPriceBundle,
  type EquityScreen,
  type EquitySecuritySummary,
  type EquityUniversePage,
  type EquityUniverseQuery,
  type EquityUniverseRow,
  type ResearchSourceRef,
  type SourcedMetric,
} from "@robinhood-agent/shared";
import { db } from "../client.js";
import * as schema from "../schema/index.js";
import { withTransaction, type Transaction } from "../transactions.js";

type QueryExecutor = Pick<Transaction, "execute">;

async function lockIssuerNormalization(executor: QueryExecutor, issuerId: string): Promise<void> {
  await executor.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`equity-normalize:${issuerId}`}, 0))`);
}

export async function equitySecurityIdsForTokenAddresses(
  chainId: number,
  tokenAddresses: readonly string[],
): Promise<Map<string, string>> {
  if (tokenAddresses.length === 0) return new Map();
  const normalized = [...new Set(tokenAddresses.map((address) => address.toLowerCase()))];
  const result = await db.execute<{ token_address: string; security_id: string }>(sql`
    select token_address, security_id
    from equity_token_security_links
    where chain_id = ${chainId}
      and token_address in (${sql.join(
        normalized.map((address) => sql`${address}`),
        sql`, `,
      )})
      and security_id is not null
  `);
  return new Map(result.rows.map((row) => [row.token_address.toLowerCase(), row.security_id]));
}

function asIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Drizzle expands a JavaScript array interpolated into `sql` as a parenthesized
 * row expression. That shape cannot be cast to a PostgreSQL array, so raw SQL
 * `IN` clauses must build their parameter list explicitly. */
function sqlValueList(values: readonly string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}

function sqlUuidList(values: readonly string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}::uuid`),
    sql`, `,
  );
}

/** Enum membership lookups that avoid per-row Zod enum parsing. */
const METRIC_KEY_SET = new Set<string>(equityMetricKeySchema.options);
const QUALITY_FLAG_SET = new Set<string>(equityQualityFlagSchema.options);

type RawTokenSubject = {
  id: string;
  issuer_id: string | null;
  chain_id: number | string;
  token_address: string;
  rhj_asset_id: string | null;
  token_symbol: string;
  token_name: string;
  current_multiplier: string | null;
  isin: string | null;
  country_code: string | null;
  currency: string | null;
  expected_type: TokenIdentitySubject["expectedType"];
};

type RawSecCandidate = {
  cik: string;
  ticker: string;
  exchange: string | null;
  name: string;
  normalized_name: string;
};

type RawSecurityRow = {
  security_id: string;
  slug: string;
  display_name: string;
  security_type: EquitySecuritySummary["securityType"];
  isin: string | null;
  figi: string | null;
  composite_figi: string | null;
  share_class_figi: string | null;
  primary_ticker: string | null;
  primary_exchange: string | null;
  exchange_mic: string | null;
  trading_currency: string | null;
  adr_ratio: string | null;
  adr_quote_basis: EquitySecuritySummary["adrQuoteBasis"];
  shares_basis: EquitySecuritySummary["sharesBasis"];
  issuer_security_count: number | string;
  identity_status: EquitySecuritySummary["identityStatus"];
  security_updated_at: string;
  issuer_id: string | null;
  cik: string | null;
  legal_name: string | null;
  entity_type: string | null;
  sic: string | null;
  sic_description: string | null;
  sector: string | null;
  fiscal_year_end: string | null;
  filing_regime: "domestic" | "foreign_private" | "fund" | "private" | "unknown" | null;
  coverage_tier: EquitySecuritySummary["coverageTier"] | null;
  coverage_reasons: unknown;
  issuer_updated_at: string | null;
  chain_id: number | string;
  token_address: string;
  rhj_asset_id: string | null;
  token_symbol: string;
  token_name: string;
  current_multiplier: string | null;
  latest_filing_id: string | null;
  latest_accession_number: string | null;
  latest_display_accession: string | null;
  latest_form: string | null;
  latest_base_form: string | null;
  latest_amendment: boolean | null;
  latest_category: RawFilingRow["category"] | null;
  latest_filed_date: string | null;
  latest_report_date: string | null;
  latest_accepted_at: string | null;
  latest_primary_document: string | null;
  latest_items: unknown;
  latest_inline_xbrl: boolean | null;
  latest_source_url: string | null;
  latest_content_state: RawFilingRow["content_state"] | null;
  snapshot_as_of: string | null;
  snapshot_date: string | null;
  reference_quote_value: string | null;
  reference_quote_currency: string | null;
  reference_quote_at: string | null;
  token_reference_value: string | null;
  token_reference_currency: string | null;
  token_reference_at: string | null;
  token_market_value: string | null;
  token_market_quote_currency: string | null;
  token_market_at: string | null;
  token_market_status: EquityPriceBundle["tokenMarket"]["status"] | null;
  token_market_pair_id: string | null;
  token_spread_to_reference_pct: string | null;
  token_liquidity_usd: string | null;
  token_volume_24h_usd: string | null;
  token_liquidity_status: EquityUniverseRow["tokenLiquidityStatus"];
  market_cap: string | null;
  revenue_growth_ttm: string | null;
  operating_margin: string | null;
  metric_details: unknown;
  source_refs: unknown;
};

type RawMetricRow = {
  metric_key: string;
  value: string;
  unit: string;
  currency: string | null;
  periodicity: SourcedMetric["periodicity"];
  period_end: string;
  source_fact_ids: unknown;
  quality_flags: unknown;
  derivation: string;
};

type RawFilingRow = {
  id: string;
  issuer_id: string;
  accession_number: string;
  display_accession: string;
  form: string;
  base_form: string;
  amendment: boolean;
  category: EquityFiling["category"];
  filed_date: string;
  report_date: string | null;
  accepted_at: string | null;
  primary_document: string | null;
  file_number: string | null;
  film_number: string | null;
  items: unknown;
  inline_xbrl: boolean;
  source_url: string;
  archive_path: string;
  metadata_hash: string;
  content_hash: string | null;
  content_state: EquityFiling["contentState"];
  source_retrieved_at: string;
  created_at: string;
  updated_at: string;
};

type RawEventRow = {
  id: string;
  event_type: string;
  occurred_at: string | null;
  announced_at: string | null;
  effective_at: string | null;
  title: string;
  summary: string | null;
  estimated: boolean;
  confidence: string | number;
  source_filing_id: string | null;
  source_document_id: string | null;
  source_accession_number: string | null;
};

function mapTokenSubject(row: RawTokenSubject): TokenIdentitySubject {
  const expectedTypes = new Set<TokenIdentitySubject["expectedType"]>([
    "common_stock",
    "preferred_stock",
    "adr",
    "etf",
    "fund",
    "unit",
    "private",
    "other",
  ]);
  return {
    linkId: row.id,
    issuerId: row.issuer_id,
    chainId: numberValue(row.chain_id),
    tokenAddress: row.token_address.toLowerCase(),
    rhjAssetId: row.rhj_asset_id,
    tokenSymbol: row.token_symbol,
    tokenName: row.token_name,
    currentMultiplier: row.current_multiplier,
    isin: row.isin,
    countryCode: row.country_code,
    currency: row.currency,
    expectedType: expectedTypes.has(row.expected_type) ? row.expected_type : "other",
  };
}

async function findSecurityForCandidate(
  executor: QueryExecutor,
  candidate: NonNullable<IdentityResolution["accepted"]>,
): Promise<string | null> {
  if (candidate.provider === "persisted" && safeUuid(candidate.providerId)) {
    const exact = await executor.execute<{ id: string }>(sql`
      select id from equity_securities where id = ${candidate.providerId}::uuid
    `);
    return exact.rows[0]?.id ?? null;
  }
  const result = await executor.execute<{ id: string }>(sql`
    select s.id
    from equity_securities s
    left join equity_issuers i on i.id = s.issuer_id
    where (${candidate.isin}::text is not null and s.isin = ${candidate.isin})
       or (${candidate.figi}::text is not null and s.figi = ${candidate.figi})
       or (${candidate.shareClassFigi}::text is not null and s.share_class_figi = ${candidate.shareClassFigi})
       or (
         ${candidate.cik}::text is not null
         and ${candidate.ticker}::text is not null
         and i.cik = ${candidate.cik}
         and upper(s.primary_ticker) = upper(${candidate.ticker})
         and (
           (${candidate.exchangeMic}::text is not null and s.exchange_mic = ${candidate.exchangeMic})
           or (${candidate.exchange}::text is not null and s.primary_exchange = ${candidate.exchange})
           or (${candidate.exchangeMic}::text is null and ${candidate.exchange}::text is null)
         )
       )
    order by (s.isin = ${candidate.isin}) desc nulls last, s.id
    limit 1
  `);
  return result.rows[0]?.id ?? null;
}

function tokenLiquidityStatusSql(): SQL {
  return sql`case
    when snap.token_market_status = 'stale' then 'stale'
    when snap.token_market_status in ('unavailable', 'no_pair', 'initializing') then 'unavailable'
    when snap.token_liquidity_usd is null then 'unavailable'
    when snap.token_market_at is null or snap.token_market_at < now() - interval '24 hours' then 'stale'
    when snap.token_liquidity_usd < 100000 then 'thin'
    else 'healthy'
  end`;
}

function securitySql(where: SQL, order: SQL, limit: number, offset: number): SQL {
  return sql`
    select
      s.id as security_id, s.slug, s.display_name, s.security_type, s.isin,
      s.figi, s.composite_figi, s.share_class_figi,
      s.primary_ticker, s.primary_exchange, s.exchange_mic, s.trading_currency,
      s.adr_ratio, s.adr_quote_basis, s.shares_basis,
      (select count(*)::int from equity_securities issuer_security
       where issuer_security.issuer_id = s.issuer_id
         and (issuer_security.active_to is null or issuer_security.active_to >= current_date)) as issuer_security_count,
      l.status as identity_status, s.updated_at as security_updated_at,
      i.id as issuer_id, i.cik, i.legal_name, i.entity_type, i.sic,
      i.sic_description, i.sector, i.fiscal_year_end, i.filing_regime,
      i.coverage_tier, i.coverage_reasons, i.updated_at as issuer_updated_at,
      l.chain_id, l.token_address, l.rhj_asset_id,
      coalesce(r.symbol, s.primary_ticker, 'N/A') as token_symbol,
      coalesce(r.name, s.display_name) as token_name,
      r.current_multiplier,
      filing.id as latest_filing_id,
      filing.accession_number as latest_accession_number,
      filing.display_accession as latest_display_accession,
      filing.form as latest_form,
      filing.base_form as latest_base_form,
      filing.amendment as latest_amendment,
      filing.category as latest_category,
      filing.filed_date as latest_filed_date,
      filing.report_date as latest_report_date,
      filing.accepted_at as latest_accepted_at,
      filing.primary_document as latest_primary_document,
      filing.items as latest_items,
      filing.inline_xbrl as latest_inline_xbrl,
      filing.source_url as latest_source_url,
      filing.content_state as latest_content_state,
      snap.as_of as snapshot_as_of, snap.snapshot_date,
      snap.reference_quote_value, snap.reference_quote_currency, snap.reference_quote_at,
      snap.token_reference_value, snap.token_reference_currency, snap.token_reference_at,
      snap.token_market_value, snap.token_market_quote_currency, snap.token_market_at, snap.token_market_status,
      snap.token_market_pair_id, snap.token_spread_to_reference_pct,
      snap.token_liquidity_usd, snap.token_volume_24h_usd,
      ${tokenLiquidityStatusSql()} as token_liquidity_status,
      snap.market_cap, snap.revenue_growth_ttm, snap.operating_margin,
      snap.metric_details, snap.source_refs
    from equity_securities s
    left join equity_issuers i on i.id = s.issuer_id
    join lateral (
      select link.* from equity_token_security_links link
      where link.security_id = s.id
      order by exists (
        select 1 from chain_token_registry active_token
        where active_token.chain_id = link.chain_id
          and lower(active_token.address) = link.token_address
          and active_token.source_type = 'rhj'
          and active_token.asset_status = 'active'
      ) desc, link.locked desc, link.confidence desc nulls last, link.created_at, link.id
      limit 1
    ) l on true
    left join lateral (
      select token.symbol, token.name, token.current_multiplier, token.source_type, token.asset_status
      from chain_token_registry token
      where token.chain_id = l.chain_id and lower(token.address) = l.token_address
      order by ((token.source_type = 'rhj' and token.asset_status = 'active') is true) desc,
               token.last_refreshed_at desc nulls last, token.id
      limit 1
    ) r on true
    left join lateral (
      select f.* from equity_filings f
      where f.issuer_id = s.issuer_id
      order by f.filed_date desc, f.accepted_at desc nulls last, f.accession_number desc
      limit 1
    ) filing on true
    left join lateral (
      select m.* from equity_metric_snapshots m
      where m.security_id = s.id
      order by m.as_of desc, m.created_at desc, m.id desc
      limit 1
    ) snap on true
    where (${where})
    order by ${order}
    limit ${limit} offset ${offset}
  `;
}

async function loadUniverseRows(
  conditions: readonly SQL[],
  order: SQL,
  limit: number,
  offset: number,
): Promise<EquityUniverseRow[]> {
  const where = sql.join([sql`r.source_type = 'rhj' and r.asset_status = 'active'`, ...conditions], sql` and `);
  const result = await db.execute<RawSecurityRow>(securitySql(where, order, limit, offset));
  return result.rows.map(mapUniverseRow);
}

function mapSecurity(row: RawSecurityRow): EquitySecuritySummary {
  const issuer =
    row.issuer_id && row.legal_name
      ? {
          id: row.issuer_id,
          cik: row.cik,
          legalName: row.legal_name,
          entityType: row.entity_type,
          sic: row.sic,
          sicDescription: row.sic_description,
          sector: row.sector,
          fiscalYearEnd: row.fiscal_year_end,
          filingRegime: row.filing_regime ?? "unknown",
        }
      : null;
  const updatedCandidates = [row.security_updated_at, row.issuer_updated_at, row.snapshot_as_of]
    .map((value) => asIso(value))
    .filter((value): value is string => Boolean(value));
  return {
    id: row.security_id,
    slug: row.slug,
    displayName: row.display_name,
    securityType: row.security_type,
    primaryTicker: row.primary_ticker,
    primaryExchange: row.primary_exchange,
    exchangeMic: row.exchange_mic,
    isin: row.isin,
    figi: row.figi,
    compositeFigi: row.composite_figi,
    shareClassFigi: row.share_class_figi,
    tradingCurrency: row.trading_currency,
    adrRatio: row.adr_ratio,
    adrQuoteBasis: row.adr_quote_basis,
    sharesBasis: row.shares_basis,
    issuerSecurityCount: numberValue(row.issuer_security_count),
    identityStatus: row.identity_status,
    coverageTier: row.coverage_tier ?? "market_only",
    coverageReasons: row.issuer_id ? jsonArray<string>(row.coverage_reasons) : ["issuer_unresolved"],
    issuer,
    token: {
      chainId: numberValue(row.chain_id),
      address: row.token_address.toLowerCase(),
      rhjAssetId: row.rhj_asset_id,
      symbol: row.token_symbol,
      name: row.token_name,
      currentMultiplier: row.current_multiplier,
    },
    latestFilingAt: row.latest_accepted_at
      ? asIso(row.latest_accepted_at)
      : row.latest_filed_date
        ? `${asDate(row.latest_filed_date)}T00:00:00.000Z`
        : null,
    dataUpdatedAt: updatedCandidates.sort().at(-1) ?? null,
  };
}

function priceBundle(row: RawSecurityRow): EquityPriceBundle {
  const currency =
    row.reference_quote_currency && /^[A-Z]{3}$/.test(row.reference_quote_currency)
      ? row.reference_quote_currency
      : "USD";
  const tokenReferenceCurrency =
    row.token_reference_currency && /^[A-Z]{3}$/.test(row.token_reference_currency)
      ? row.token_reference_currency
      : "USD";
  const sourceRefs = jsonArray<ResearchSourceRef>(row.source_refs);
  const referenceAsOf = asIso(row.reference_quote_at);
  const rhjQuoteSource =
    sourceRefs.find(
      (source) =>
        source.provider === "rhj" &&
        source.id.startsWith("rhj-quote:") &&
        (!referenceAsOf || source.asOf === referenceAsOf),
    ) ?? sourceRefs.find((source) => source.provider === "rhj" && source.id.startsWith("rhj-quote:"));
  const valuationValue = row.reference_quote_value && rhjQuoteSource ? row.reference_quote_value : null;
  return {
    underlyingReference: {
      value: row.reference_quote_value,
      currency,
      asOf: asIso(row.reference_quote_at),
      source: "rhj",
    },
    tokenReference: {
      value: row.token_reference_value,
      currency: tokenReferenceCurrency,
      asOf: asIso(row.token_reference_at),
      source: "rhj",
    },
    tokenMarket: {
      value: row.token_market_value,
      quoteCurrency: row.token_market_quote_currency,
      asOf: asIso(row.token_market_at),
      source: "dexscreener",
      status: row.token_market_status ?? "unavailable",
      pairId: row.token_market_pair_id,
      liquidityUsd: row.token_liquidity_usd,
      volume24hUsd: row.token_volume_24h_usd,
      spreadToReferencePct: row.token_spread_to_reference_pct,
    },
    valuationInput: {
      value: valuationValue,
      currency: valuationValue ? currency : null,
      asOf: valuationValue ? referenceAsOf : null,
      sourceRef: valuationValue ? (rhjQuoteSource?.id ?? null) : null,
      reasonUnavailable: valuationValue
        ? null
        : row.reference_quote_value
          ? "rhj_reference_source_unavailable"
          : "rhj_reference_quote_unavailable",
    },
  };
}

function sourcedValue(
  value: string | null,
  row: RawSecurityRow,
  metricKey: EquityMetricKey,
  unit: string,
  currency: string | null,
): EquityUniverseRow["marketCap"] {
  const metric = sourcedMetricSchema.safeParse(jsonRecord<Record<string, unknown>>(row.metric_details)[metricKey]);
  if (metric.success) {
    return {
      value,
      unit: metric.data.unit,
      currency: metric.data.currency,
      sourceIds: metric.data.sourceIds,
      asOf:
        metricKey === "market_cap"
          ? asIso(row.snapshot_as_of)
          : metric.data.periodEnd
            ? `${metric.data.periodEnd}T00:00:00.000Z`
            : asIso(row.snapshot_as_of),
      unavailableReason: metric.data.unavailableReason,
      qualityFlags: metric.data.qualityFlags,
    };
  }
  return {
    value,
    unit,
    currency,
    sourceIds: [],
    asOf: asIso(row.snapshot_as_of),
    unavailableReason: value === null ? "metric_unavailable" : null,
    qualityFlags: [],
  };
}

function mapUniverseRow(row: RawSecurityRow): EquityUniverseRow {
  const marketCurrency =
    row.reference_quote_currency && /^[A-Z]{3}$/.test(row.reference_quote_currency)
      ? row.reference_quote_currency
      : "USD";
  return {
    security: mapSecurity(row),
    prices: priceBundle(row),
    marketCap: sourcedValue(row.market_cap, row, "market_cap", marketCurrency, marketCurrency),
    revenueGrowthTtm: sourcedValue(row.revenue_growth_ttm, row, "revenue_growth_yoy", "ratio", null),
    operatingMargin: sourcedValue(row.operating_margin, row, "operating_margin", "ratio", null),
    latestFiling: row.latest_filing_id ? mapLatestFiling(row) : null,
    tokenLiquidityStatus: row.token_liquidity_status,
  };
}

function mapLatestFiling(row: RawSecurityRow): EquityFiling {
  if (
    !row.latest_filing_id ||
    !row.latest_accession_number ||
    !row.latest_display_accession ||
    !row.latest_form ||
    !row.latest_base_form ||
    !row.latest_filed_date ||
    !row.latest_source_url ||
    !row.latest_content_state
  ) {
    throw new Error("Incomplete latest filing projection");
  }
  return {
    id: row.latest_filing_id,
    accessionNumber: row.latest_accession_number,
    displayAccession: row.latest_display_accession,
    form: row.latest_form,
    baseForm: row.latest_base_form,
    amendment: row.latest_amendment ?? false,
    filedDate: asDate(row.latest_filed_date) ?? "1970-01-01",
    reportDate: asDate(row.latest_report_date),
    acceptedAt: asIso(row.latest_accepted_at),
    primaryDocument: row.latest_primary_document,
    items: jsonArray<string>(row.latest_items),
    inlineXbrl: row.latest_inline_xbrl ?? false,
    sourceUrl: row.latest_source_url,
    contentState: row.latest_content_state,
    title: `${row.latest_form} filed with the SEC`,
    category: row.latest_category ?? "other",
  };
}

function mapRawFiling(row: RawFilingRow): EquityFiling {
  return {
    id: row.id,
    accessionNumber: row.accession_number,
    displayAccession: row.display_accession,
    form: row.form,
    baseForm: row.base_form,
    amendment: row.amendment,
    filedDate: asDate(row.filed_date) ?? "1970-01-01",
    reportDate: asDate(row.report_date),
    acceptedAt: asIso(row.accepted_at),
    primaryDocument: row.primary_document,
    items: jsonArray<string>(row.items),
    inlineXbrl: row.inline_xbrl,
    sourceUrl: row.source_url,
    contentState: row.content_state,
    title: `${row.form} filed with the SEC`,
    category: row.category,
  };
}

function mapFiling(row: typeof schema.equityFiling.$inferSelect): EquityFiling {
  return {
    id: row.id,
    accessionNumber: row.accessionNumber,
    displayAccession: row.displayAccession,
    form: row.form,
    baseForm: row.baseForm,
    amendment: row.amendment,
    filedDate: row.filedDate,
    reportDate: row.reportDate,
    acceptedAt: asIso(row.acceptedAt),
    primaryDocument: row.primaryDocument,
    items: row.items,
    inlineXbrl: row.inlineXbrl,
    sourceUrl: row.sourceUrl,
    contentState: row.contentState,
    title: `${row.form} filed with the SEC`,
    category: isFilingCategory(row.category) ? row.category : "other",
  };
}

function mapObservation(row: typeof schema.equityFinancialObservation.$inferSelect): EquityFinancialObservation {
  return {
    id: row.id,
    metricKey: metricKeyOf(row.metricKey),
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    fiscalYear: row.fiscalYear,
    fiscalPeriod: row.fiscalPeriod,
    periodicity: row.periodicity,
    value: row.value,
    unit: row.unit,
    currency: row.currency,
    derivation: row.derivation,
    sourceIds: row.sourceFactIds,
    accessionNumbers: row.accessionNumbers,
    qualityFlags: qualityFlags(row.qualityFlags),
    confidence: Number(row.confidence),
    restated: row.qualityFlags.includes("restated"),
    filedAt: row.filedAt,
  };
}

function mapBrief(row: typeof schema.equityResearchBrief.$inferSelect): EquityBrief {
  return equityBriefSchema.parse({
    id: row.id,
    securityId: row.securityId,
    kind: row.kind,
    status: row.status,
    sections: row.sections,
    dataCutoff: row.dataCutoff.toISOString(),
    inputDataHash: row.inputDataHash,
    modelProvider: row.modelProvider,
    modelAlias: row.modelAlias,
    modelId: row.modelId,
    failureCode: row.failureCode,
    createdAt: row.createdAt.toISOString(),
  });
}

function isMetricKey(value: string): value is EquityMetricKey {
  return METRIC_KEY_SET.has(value);
}

/** Enum membership check + cast; throws on an unknown key like the previous Zod parse. */
function metricKeyOf(value: string): EquityMetricKey {
  if (!METRIC_KEY_SET.has(value)) throw new Error(`Unknown equity metric key: ${value}`);
  return value as EquityMetricKey;
}

function qualityFlags(value: unknown): EquityFinancialObservation["qualityFlags"] {
  return jsonArray<unknown>(value).flatMap((entry) =>
    typeof entry === "string" && QUALITY_FLAG_SET.has(entry) ? [entry as EquityQualityFlag] : [],
  );
}

function isFilingCategory(value: string): value is EquityFiling["category"] {
  return ["fundamentals", "material_event", "proxy", "insider", "fund", "other"].includes(value);
}

function isEventType(value: string): value is EquityEvent["type"] {
  return [
    "filing",
    "earnings_release",
    "material_8k",
    "insider_transaction",
    "dividend",
    "split",
    "corporate_action",
    "estimated_filing_window",
  ].includes(value);
}

function isSecurityType(value: unknown): value is EquitySecuritySummary["securityType"] {
  return (
    typeof value === "string" &&
    ["common_stock", "preferred_stock", "adr", "etf", "fund", "unit", "private", "other"].includes(value)
  );
}

const metricLabels: Record<EquityMetricKey, string> = {
  revenue: "Revenue",
  cost_of_revenue: "Cost of revenue",
  gross_profit: "Gross profit",
  operating_income: "Operating income",
  net_income: "Net income",
  net_income_common: "Net income available to common",
  eps_basic: "Basic EPS",
  eps_diluted: "Diluted EPS",
  weighted_shares_basic: "Weighted shares (basic)",
  weighted_shares_diluted: "Weighted shares (diluted)",
  cash: "Cash and equivalents",
  current_assets: "Current assets",
  current_liabilities: "Current liabilities",
  assets: "Total assets",
  liabilities: "Total liabilities",
  equity: "Stockholders' equity",
  preferred_equity: "Preferred equity",
  noncontrolling_interest: "Noncontrolling interest",
  common_equity: "Common equity",
  short_term_debt: "Current debt and lease obligations",
  long_term_debt: "Long-term debt",
  total_debt: "Total debt",
  net_debt: "Net debt",
  operating_cash_flow: "Operating cash flow",
  capital_expenditure: "Capital expenditure",
  share_repurchases: "Share repurchases",
  dividends_paid: "Dividends paid",
  shares_outstanding: "Shares outstanding",
  free_cash_flow: "Free cash flow",
  revenue_growth_yoy: "TTM revenue growth (YoY)",
  revenue_growth_quarter_yoy: "Quarterly revenue growth (YoY)",
  revenue_growth_annual_yoy: "Annual revenue growth (YoY)",
  gross_margin: "Gross margin",
  operating_margin: "Operating margin",
  net_margin: "Net margin",
  fcf_margin: "FCF margin",
  current_ratio: "Current ratio",
  debt_to_equity: "Debt to equity",
  roa: "Return on assets",
  roe: "Return on equity",
  roic: "Return on invested capital",
  market_cap: "Market capitalization",
  enterprise_value: "Enterprise value",
  pe: "Price / earnings",
  ps: "Price / sales",
  pb: "Price / book",
  ev_sales: "EV / sales",
  ev_operating_income: "EV / operating income",
  fcf_yield: "Free-cash-flow yield",
  earnings_yield: "Earnings yield",
};

function metricLabel(key: EquityMetricKey): string {
  return metricLabels[key];
}

const statementMetricKeys: Record<"income" | "balance" | "cash_flow" | "shares", EquityMetricKey[]> = {
  income: [
    "revenue",
    "cost_of_revenue",
    "gross_profit",
    "operating_income",
    "net_income",
    "net_income_common",
    "eps_basic",
    "eps_diluted",
  ],
  balance: [
    "cash",
    "current_assets",
    "current_liabilities",
    "assets",
    "liabilities",
    "equity",
    "preferred_equity",
    "noncontrolling_interest",
    "short_term_debt",
    "long_term_debt",
  ],
  cash_flow: ["operating_cash_flow", "capital_expenditure", "share_repurchases", "dividends_paid", "free_cash_flow"],
  shares: ["weighted_shares_basic", "weighted_shares_diluted", "shares_outstanding"],
};

const ratioMetricKeys = new Set<EquityMetricKey>([
  "revenue_growth_yoy",
  "revenue_growth_quarter_yoy",
  "revenue_growth_annual_yoy",
  "gross_margin",
  "operating_margin",
  "net_margin",
  "fcf_margin",
  "current_ratio",
  "debt_to_equity",
  "roa",
  "roe",
  "roic",
  "pe",
  "ps",
  "pb",
  "ev_sales",
  "ev_operating_income",
  "fcf_yield",
  "earnings_yield",
]);
function derivedFormula(key: EquityMetricKey): string | null {
  const formulas: Partial<Record<EquityMetricKey, string>> = {
    market_cap: "defensible underlying reference price × matched shares outstanding",
    common_equity: "stockholders' equity attributable to parent - reported preferred equity",
    total_debt: "current debt and lease obligations + noncurrent long-term debt",
    net_debt: "total debt - eligible unrestricted cash and cash equivalents",
    enterprise_value: "market capitalization + debt + preferred equity + noncontrolling interest - eligible cash",
    revenue_growth_yoy: "latest four-quarter revenue / preceding four-quarter revenue - 1",
    revenue_growth_quarter_yoy: "current standalone-quarter revenue / prior-year standalone-quarter revenue - 1",
    revenue_growth_annual_yoy: "current annual revenue / prior annual revenue - 1",
    gross_margin: "gross profit / revenue",
    operating_margin: "operating income / revenue",
    net_margin: "net income / revenue",
    fcf_margin: "free cash flow / revenue",
    current_ratio: "current assets / current liabilities",
    debt_to_equity: "total debt / equity",
    pe: "market capitalization / TTM net income available to common",
    ps: "market capitalization / TTM revenue",
    pb: "market capitalization / latest equity",
    ev_sales: "enterprise value / TTM revenue",
    ev_operating_income: "enterprise value / TTM operating income",
    fcf_yield: "TTM free cash flow / market capitalization",
    earnings_yield: "TTM net income available to common / market capitalization",
  };
  return formulas[key] ?? null;
}

const metricOrderByKey = new Map(
  Object.keys(metricLabels).map((key, index) => [key as EquityMetricKey, index] as const),
);
function metricOrder(key: EquityMetricKey): number {
  return metricOrderByKey.get(key) ?? Object.keys(metricLabels).length;
}

/**
 * Merge the latest stored metric snapshot into an observation-derived metric
 * map (shared by the single- and batched-security metric paths). Snapshot
 * values override observation-derived values per metric key; the map is
 * mutated in place.
 */
function applySnapshotToMetrics(
  metrics: Map<EquityMetricKey, SourcedMetric>,
  snapshot: typeof schema.equityMetricSnapshot.$inferSelect,
): void {
  const snapshotCurrency =
    snapshot.referenceQuoteCurrency && /^[A-Z]{3}$/.test(snapshot.referenceQuoteCurrency)
      ? snapshot.referenceQuoteCurrency
      : "USD";
  const sourceIds = jsonArray<ResearchSourceRef>(snapshot.sourceRefs).map((source) => source.id);
  const metricDetails = jsonRecord<Record<string, unknown>>(snapshot.metricDetails);
  const snapshotValues: Partial<Record<EquityMetricKey, string | null>> = {
    market_cap: snapshot.marketCap,
    enterprise_value: snapshot.enterpriseValue,
    revenue_growth_yoy: snapshot.revenueGrowthTtm,
    gross_margin: snapshot.grossMargin,
    operating_margin: snapshot.operatingMargin,
    net_margin: snapshot.netMargin,
    fcf_margin: snapshot.fcfMargin,
    current_ratio: snapshot.currentRatio,
    debt_to_equity: snapshot.debtToEquity,
    roa: snapshot.roa,
    roe: snapshot.roe,
    roic: snapshot.roic,
    pe: snapshot.pe,
    ps: snapshot.ps,
    pb: snapshot.pb,
    ev_sales: snapshot.evSales,
    ev_operating_income: snapshot.evOperatingIncome,
    fcf_yield: snapshot.fcfYield,
    earnings_yield: snapshot.earningsYield,
    ...(snapshot.additionalMetrics as Partial<Record<EquityMetricKey, string | null>>),
  };
  for (const [key, value] of Object.entries(snapshotValues)) {
    if (!isMetricKey(key) || value === undefined) continue;
    const detail = sourcedMetricSchema.safeParse(metricDetails[key]);
    if (detail.success) {
      metrics.set(key, detail.data);
      continue;
    }
    metrics.set(key, {
      key,
      label: metricLabel(key),
      value,
      unit: ratioMetricKeys.has(key)
        ? "ratio"
        : key === "market_cap" || key === "enterprise_value"
          ? snapshotCurrency
          : null,
      currency: key === "market_cap" || key === "enterprise_value" ? snapshotCurrency : null,
      periodicity: null,
      periodEnd: snapshot.snapshotDate,
      sourceIds,
      qualityFlags: [],
      formula: derivedFormula(key),
      unavailableReason: value === null ? "required_input_unavailable" : null,
    });
  }
}

function addNumericFilter(
  conditions: SQL[],
  column: SQL,
  value: string | undefined,
  operator: ">=" | "<=",
  includeUnknown: boolean,
): void {
  if (value === undefined) return;
  const comparison = operator === ">=" ? sql`${column} >= ${value}::numeric` : sql`${column} <= ${value}::numeric`;
  conditions.push(includeUnknown ? sql`(${comparison} or ${column} is null)` : comparison);
}

function screenSortExpression(field: EquityScreen["sort"]["field"]): SQL {
  switch (field) {
    case "display_name":
      return sql`s.display_name`;
    case "market_cap":
      return sql`snap.market_cap`;
    case "revenue_growth_ttm":
      return sql`snap.revenue_growth_ttm`;
    case "operating_margin":
      return sql`snap.operating_margin`;
    case "fcf_yield":
      return sql`snap.fcf_yield`;
    case "debt_to_equity":
      return sql`snap.debt_to_equity`;
    case "token_liquidity_usd":
      return sql`snap.token_liquidity_usd`;
    case "latest_filing_at":
      return sql`coalesce(filing.accepted_at, filing.filed_date::timestamp at time zone 'UTC')`;
  }
}

function encodeOffset(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

function escapeLikePattern(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function decodeOffset(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object" && "offset" in parsed) {
      const offset = parsed.offset;
      return typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    }
  } catch {
    // Invalid cursors safely restart at the first page. Route validation keeps
    // the cursor bounded; it never reaches SQL as an untrusted fragment.
  }
  return 0;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

function asDate(value: Date | string | null | undefined): string | null {
  return asIso(value)?.slice(0, 10) ?? null;
}

function numberValue(value: string | number | null | undefined): number {
  return value === null || value === undefined ? 0 : Number(value);
}

function jsonArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function jsonRecord<T extends Record<string, unknown>>(value: unknown): T {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as T;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as T) : ({} as T);
    } catch {
      return {} as T;
    }
  }
  return {} as T;
}

function sha256(value: unknown): string {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
}

function safeUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function dedupeCandidates(rows: readonly IdentityCandidate[]): IdentityCandidate[] {
  return [...new Map(rows.map((row) => [`${row.provider}:${row.providerId}`, row])).values()];
}

function mapSecCandidateRow(row: RawSecCandidate): IdentityCandidate {
  return {
    provider: "sec",
    providerId: `sec:${row.cik}:${row.ticker}`,
    cik: row.cik,
    isin: null,
    ticker: row.ticker,
    exchange: row.exchange,
    exchangeMic: null,
    name: row.name,
    // The SEC ticker file has no instrument-type column. Plain "Trust" is
    // not fund evidence (many REITs and operating business trusts use it),
    // so only explicit fund/ETF language gets the specialized type here.
    securityType: /\b(?:etf|exchange[ -]traded fund|investment fund|index fund|mutual fund)\b/i.test(row.name)
      ? "fund"
      : "common_stock",
    countryCode: "US",
    currency: "USD",
    figi: null,
    compositeFigi: null,
    shareClassFigi: null,
  };
}

/** Coverage is derived from slowly-changing universe data; a short TTL cache
 * keeps the full-universe aggregate off every universe/screen page load. */
const COVERAGE_SUMMARY_TTL_MS = 30_000;

export class EquityResearchDbRepository implements EquityResearchRepository {
  private coverageCache: { value: EquityCoverageSummary; at: number } | null = null;

  private invalidateCoverageCache(): void {
    this.coverageCache = null;
  }

  async ensureTokenLinksFromRegistry(): Promise<{ created: number; updated: number }> {
    const result = await db.execute<{ inserted: number; updated: number }>(sql`
      with source as (
        select chain_id, lower(address) as token_address, robinhood_uid, source_id,
               symbol, name, current_multiplier, isin, source_version, source_generated_at, metadata
        from chain_token_registry
        where source_type = 'rhj'
          and asset_status = 'active'
          and address ~* '^0x[0-9a-f]{40}$'
      ), existing_links as (
        select source.*, link.security_id as existing_security_id
        from source
        left join equity_token_security_links link
          on link.chain_id = source.chain_id and link.token_address = source.token_address
      ), placeholders as (
        insert into equity_securities (
          slug, security_type, display_name, identity_status,
          created_at, updated_at
        )
        select
          'token-' || chain_id::text || '-' || replace(token_address, '0x', ''),
          case
            when lower(coalesce(metadata->>'securityType', '')) in ('common_stock','preferred_stock','adr','etf','fund','unit','private','other')
              then lower(metadata->>'securityType')::equity_security_type
            when lower(name) like '% etf%' then 'etf'::equity_security_type
            else 'other'::equity_security_type
          end,
          name, 'unresolved', now(), now()
        from existing_links
        where existing_security_id is null
        on conflict (slug) do update set
          display_name = excluded.display_name,
          security_type = case when equity_securities.identity_status = 'resolved'
            then equity_securities.security_type else excluded.security_type end,
          updated_at = now()
        returning id, slug
      ), resolved_source as (
        select existing_links.chain_id, existing_links.token_address,
               existing_links.robinhood_uid, existing_links.source_id,
               existing_links.symbol, existing_links.name,
               existing_links.current_multiplier, existing_links.isin,
               existing_links.source_version, existing_links.source_generated_at,
               existing_links.metadata,
               coalesce(existing_links.existing_security_id, placeholders.id) as security_id
        from existing_links
        left join placeholders
          on placeholders.slug = 'token-' || existing_links.chain_id::text || '-'
            || replace(existing_links.token_address, '0x', '')
      ), upserted as (
        insert into equity_token_security_links (
          chain_id, token_address, rhj_asset_id, security_id, status, evidence, created_at, updated_at
        )
        select resolved_source.chain_id, resolved_source.token_address,
               coalesce(resolved_source.robinhood_uid, resolved_source.source_id),
               resolved_source.security_id, 'unresolved',
               jsonb_build_object(
                 'registryMetadata', resolved_source.metadata,
                 'sourceVersion', resolved_source.source_version,
                 'sourceGeneratedAt', resolved_source.source_generated_at
               ), now(), now()
        from resolved_source
        on conflict (chain_id, token_address) do update set
          rhj_asset_id = coalesce(excluded.rhj_asset_id, equity_token_security_links.rhj_asset_id),
          security_id = coalesce(equity_token_security_links.security_id, excluded.security_id),
          evidence = equity_token_security_links.evidence || excluded.evidence,
          updated_at = now()
        returning chain_id, token_address, security_id, (xmax = 0)::int as was_inserted
      ), aliases as (
        insert into equity_security_aliases (
          security_id, alias_type, value, normalized_value, source, created_at
        )
        select alias.security_id, alias.alias_type, alias.value, lower(alias.value), 'rhj', now()
        from (
          select upserted.security_id, 'token_symbol'::text as alias_type, resolved_source.symbol as value
          from upserted join resolved_source using (chain_id, token_address)
          where upserted.security_id is not null and resolved_source.symbol <> ''
          union all
          select upserted.security_id, 'rhj_name'::text, resolved_source.name
          from upserted join resolved_source using (chain_id, token_address)
          where upserted.security_id is not null and resolved_source.name <> ''
        ) alias
        on conflict (security_id, alias_type, normalized_value, source) do nothing
        returning id
      )
      select coalesce(sum(was_inserted), 0)::int as inserted,
             (count(*) - coalesce(sum(was_inserted), 0))::int as updated
      from upserted
    `);
    const row = result.rows[0];
    this.invalidateCoverageCache();
    return { created: numberValue(row?.inserted), updated: numberValue(row?.updated) };
  }

  async listTokenIdentitySubjects(statuses: readonly string[], limit: number): Promise<TokenIdentitySubject[]> {
    if (statuses.length === 0) return [];
    const result = await db.execute<RawTokenSubject>(sql`
      select l.id, s.issuer_id, l.chain_id, l.token_address, l.rhj_asset_id,
             coalesce(r.symbol, '') as token_symbol,
             coalesce(r.name, r.symbol, 'Unknown security') as token_name,
             r.current_multiplier,
             coalesce(r.isin, r.metadata->>'isin', r.metadata->>'underlyingIsin') as isin,
             coalesce(r.metadata->>'countryCode', r.metadata->>'country') as country_code,
             upper(coalesce(r.metadata->>'currency', r.metadata->>'tradingCurrency')) as currency,
             case
               when lower(coalesce(r.metadata->>'securityType', '')) in ('etf', 'fund') then lower(r.metadata->>'securityType')
               when lower(coalesce(r.name, '')) like '% etf%' then 'etf'
               when lower(coalesce(r.metadata->>'securityType', '')) in ('common_stock','preferred_stock','adr','unit','private')
                 then lower(r.metadata->>'securityType')
               else 'other'
             end as expected_type
      from equity_token_security_links l
      join chain_token_registry r
        on r.chain_id = l.chain_id and lower(r.address) = l.token_address
      left join equity_securities s on s.id = l.security_id
      where l.status in (${sqlValueList(statuses)})
        and r.source_type = 'rhj'
        and r.asset_status = 'active'
      order by l.updated_at asc, l.id asc
      limit ${Math.max(1, Math.min(limit, 10_000))}
    `);
    return result.rows.map(mapTokenSubject);
  }

  async getTokenIdentitySubject(linkId: string): Promise<TokenIdentitySubject | null> {
    const result = await db.execute<RawTokenSubject>(sql`
      select l.id, s.issuer_id, l.chain_id, l.token_address, l.rhj_asset_id,
             coalesce(r.symbol, '') as token_symbol,
             coalesce(r.name, r.symbol, 'Unknown security') as token_name,
             r.current_multiplier,
             coalesce(r.isin, r.metadata->>'isin', r.metadata->>'underlyingIsin') as isin,
             coalesce(r.metadata->>'countryCode', r.metadata->>'country') as country_code,
             upper(coalesce(r.metadata->>'currency', r.metadata->>'tradingCurrency')) as currency,
             case
               when lower(coalesce(r.metadata->>'securityType', '')) in ('etf', 'fund') then lower(r.metadata->>'securityType')
               when lower(coalesce(r.name, '')) like '% etf%' then 'etf'
               when lower(coalesce(r.metadata->>'securityType', '')) in ('common_stock','preferred_stock','adr','unit','private')
                 then lower(r.metadata->>'securityType')
               else 'other'
             end as expected_type
      from equity_token_security_links l
      join chain_token_registry r
        on r.chain_id = l.chain_id and lower(r.address) = l.token_address
      left join equity_securities s on s.id = l.security_id
      where l.id = ${linkId}
        and r.source_type = 'rhj'
      limit 1
    `);
    const row = result.rows[0];
    return row ? mapTokenSubject(row) : null;
  }

  async getTokenIdentitySubjects(linkIds: readonly string[]): Promise<TokenIdentitySubject[]> {
    const ids = [...new Set(linkIds.filter(Boolean))];
    if (ids.length === 0) return [];
    const result = await db.execute<RawTokenSubject>(sql`
      select l.id, s.issuer_id, l.chain_id, l.token_address, l.rhj_asset_id,
             coalesce(r.symbol, '') as token_symbol,
             coalesce(r.name, r.symbol, 'Unknown security') as token_name,
             r.current_multiplier,
             coalesce(r.isin, r.metadata->>'isin', r.metadata->>'underlyingIsin') as isin,
             coalesce(r.metadata->>'countryCode', r.metadata->>'country') as country_code,
             upper(coalesce(r.metadata->>'currency', r.metadata->>'tradingCurrency')) as currency,
             case
               when lower(coalesce(r.metadata->>'securityType', '')) in ('etf', 'fund') then lower(r.metadata->>'securityType')
               when lower(coalesce(r.name, '')) like '% etf%' then 'etf'
               when lower(coalesce(r.metadata->>'securityType', '')) in ('common_stock','preferred_stock','adr','unit','private')
                 then lower(r.metadata->>'securityType')
               else 'other'
             end as expected_type
      from equity_token_security_links l
      join chain_token_registry r
        on r.chain_id = l.chain_id and lower(r.address) = l.token_address
      left join equity_securities s on s.id = l.security_id
      where l.id in (${sqlUuidList(ids)})
        and r.source_type = 'rhj'
      order by l.id asc
    `);
    return result.rows.map(mapTokenSubject);
  }

  async listPersistedIdentityCandidates(subject: TokenIdentitySubject): Promise<IdentityCandidate[]> {
    const result = await db.execute<{ candidate: unknown }>(sql`
      with candidates as (
        select candidate, score, created_at
        from equity_identity_candidates
        where token_link_id = ${subject.linkId} and superseded_at is null and review_status <> 'rejected'
      ), linked_security as (
        select jsonb_build_object(
          'provider', 'persisted',
          'providerId', s.id::text,
          'cik', i.cik,
          'isin', s.isin,
          'ticker', s.primary_ticker,
          'exchange', s.primary_exchange,
          'exchangeMic', s.exchange_mic,
          'name', s.display_name,
          'securityType', s.security_type::text,
          'countryCode', s.country_code,
          'currency', s.trading_currency,
          'figi', s.figi,
          'compositeFigi', s.composite_figi,
          'shareClassFigi', s.share_class_figi
        ) as candidate, 2::numeric as score, now() as created_at
        from equity_token_security_links l
        join equity_securities s on s.id = l.security_id
        left join equity_issuers i on i.id = s.issuer_id
        where l.id = ${subject.linkId} and s.identity_status = 'resolved'
      )
      select candidate from (
        select * from candidates
        union all
        select * from linked_security
      ) available
      order by score desc, created_at desc
      limit 50
    `);
    return dedupeCandidates(
      result.rows.flatMap((row) => {
        const candidate = identityCandidateSchema.safeParse(row.candidate);
        return candidate.success ? [candidate.data] : [];
      }),
    );
  }

  /** Batched persisted-candidate lookup: one query for many links, grouped by
   * link id in-process. Per-link ordering and the 50-row cap match
   * `listPersistedIdentityCandidates` exactly. */
  async listPersistedIdentityCandidatesForLinks(
    linkIds: readonly string[],
  ): Promise<Map<string, IdentityCandidate[]>> {
    const ids = [...new Set(linkIds.filter(Boolean))];
    const byLink = new Map<string, IdentityCandidate[]>();
    if (ids.length === 0) return byLink;
    const result = await db.execute<{ link_id: string; candidate: unknown }>(sql`
      with candidates as (
        select token_link_id as link_id, candidate, score, created_at
        from equity_identity_candidates
        where token_link_id in (${sqlUuidList(ids)}) and superseded_at is null and review_status <> 'rejected'
      ), linked_security as (
        select l.id as link_id, jsonb_build_object(
          'provider', 'persisted',
          'providerId', s.id::text,
          'cik', i.cik,
          'isin', s.isin,
          'ticker', s.primary_ticker,
          'exchange', s.primary_exchange,
          'exchangeMic', s.exchange_mic,
          'name', s.display_name,
          'securityType', s.security_type::text,
          'countryCode', s.country_code,
          'currency', s.trading_currency,
          'figi', s.figi,
          'compositeFigi', s.composite_figi,
          'shareClassFigi', s.share_class_figi
        ) as candidate, 2::numeric as score, now() as created_at
        from equity_token_security_links l
        join equity_securities s on s.id = l.security_id
        left join equity_issuers i on i.id = s.issuer_id
        where l.id in (${sqlUuidList(ids)}) and s.identity_status = 'resolved'
      ), ranked as (
        select link_id, candidate,
               row_number() over (partition by link_id order by score desc, created_at desc) as rn
        from (
          select * from candidates
          union all
          select * from linked_security
        ) available
      )
      select link_id, candidate
      from ranked
      where rn <= 50
      order by link_id asc, rn asc
    `);
    for (const row of result.rows) {
      const candidate = identityCandidateSchema.safeParse(row.candidate);
      if (!candidate.success) continue;
      const rows = byLink.get(row.link_id) ?? [];
      rows.push(candidate.data);
      byLink.set(row.link_id, rows);
    }
    for (const [linkId, rows] of byLink) byLink.set(linkId, dedupeCandidates(rows));
    return byLink;
  }

  async listSecIdentityCandidates(subject: TokenIdentitySubject): Promise<IdentityCandidate[]> {
    const normalizedName = normalizeIssuerName(subject.tokenName);
    const ticker = subject.tokenSymbol.toUpperCase();
    const likeName = `%${normalizedName.split(" ").filter(Boolean).slice(0, 3).join("%")}%`;
    const result = await db.execute<RawSecCandidate>(sql`
      select cik, ticker, exchange, name, normalized_name
      from equity_sec_tickers
      where upper(ticker) = ${ticker}
         or (${normalizedName} <> '' and normalized_name like ${likeName})
      order by (upper(ticker) = ${ticker}) desc,
               (normalized_name = ${normalizedName}) desc,
               cik asc
      limit 25
    `);
    return result.rows.map(mapSecCandidateRow);
  }

  /** Batched SEC ticker-file lookup: one query for many subjects via a VALUES
   * join, grouped by link id in-process. Per-link match ordering, the 25-row
   * cap, and the row mapping match `listSecIdentityCandidates` exactly. */
  async listSecIdentityCandidatesForSubjects(
    subjects: readonly TokenIdentitySubject[],
  ): Promise<Map<string, IdentityCandidate[]>> {
    const byLink = new Map<string, IdentityCandidate[]>();
    if (subjects.length === 0) return byLink;
    const prepared = subjects.map((subject) => {
      const normalizedName = normalizeIssuerName(subject.tokenName);
      const ticker = subject.tokenSymbol.toUpperCase();
      const likeName = `%${normalizedName.split(" ").filter(Boolean).slice(0, 3).join("%")}%`;
      return { linkId: subject.linkId, ticker, normalizedName, likeName };
    });
    const values = sql.join(
      prepared.map(
        (subject) => sql`(${subject.linkId}::uuid, ${subject.ticker}, ${subject.normalizedName}, ${subject.likeName})`,
      ),
      sql`, `,
    );
    const result = await db.execute<{ link_id: string } & RawSecCandidate>(sql`
      with subjects as (
        select * from (values ${values}) as s(link_id, ticker, normalized_name, like_name)
      )
      select s.link_id, t.cik, t.ticker, t.exchange, t.name, t.normalized_name
      from equity_sec_tickers t
      join subjects s
        on upper(t.ticker) = s.ticker
        or (s.normalized_name <> '' and t.normalized_name like s.like_name)
      order by s.link_id asc,
               (upper(t.ticker) = s.ticker) desc,
               (t.normalized_name = s.normalized_name) desc,
               t.cik asc
    `);
    for (const row of result.rows) {
      const rows = byLink.get(row.link_id) ?? [];
      if (rows.length >= 25) continue;
      rows.push(mapSecCandidateRow(row));
      byLink.set(row.link_id, rows);
    }
    return byLink;
  }

  async listIdentityOverrides(): Promise<IdentityOverride[]> {
    type OverrideRow = {
      rhj_asset_id: string | null;
      chain_id: number | string | null;
      token_address: string | null;
      security_id: string | null;
      override: unknown;
      reason: string;
      cik: string | null;
      isin: string | null;
      ticker: string | null;
      exchange_mic: string | null;
      security_type: EquitySecuritySummary["securityType"] | null;
      adr_ratio: string | null;
      adr_quote_basis: EquitySecuritySummary["adrQuoteBasis"] | null;
      shares_basis: EquitySecuritySummary["sharesBasis"] | null;
    };
    const result = await db.execute<OverrideRow>(sql`
      select o.rhj_asset_id, o.chain_id, o.token_address, o.security_id,
        o.override, o.reason, i.cik, s.isin, s.primary_ticker as ticker,
        s.exchange_mic, s.security_type, s.adr_ratio, s.adr_quote_basis, s.shares_basis
      from equity_identity_overrides o
      left join equity_securities s on s.id = o.security_id
      left join equity_issuers i on i.id = s.issuer_id
      where o.locked = true
      order by o.created_at
    `);
    return result.rows.map((row) => {
      const override = jsonRecord<Record<string, unknown>>(row.override);
      const cik = row.cik ?? (typeof override["cik"] === "string" ? override["cik"] : null);
      const isin = row.isin ?? (typeof override["isin"] === "string" ? override["isin"] : null);
      const ticker = row.ticker ?? (typeof override["ticker"] === "string" ? override["ticker"] : null);
      const exchangeMic =
        row.exchange_mic ?? (typeof override["exchangeMic"] === "string" ? override["exchangeMic"] : null);
      const adrRatio = row.adr_ratio ?? (typeof override["adrRatio"] === "string" ? override["adrRatio"] : null);
      return {
        ...(row.rhj_asset_id ? { rhjAssetId: row.rhj_asset_id } : {}),
        ...(row.chain_id ? { chainId: numberValue(row.chain_id) } : {}),
        ...(row.token_address ? { tokenAddress: row.token_address } : {}),
        ...(row.security_id ? { securityId: row.security_id } : {}),
        decision: override["decision"] === "rejected" ? "rejected" : "resolved",
        ...(cik ? { cik } : {}),
        ...(isin ? { isin } : {}),
        ...(ticker ? { ticker } : {}),
        ...(exchangeMic ? { exchangeMic } : {}),
        ...(adrRatio ? { adrRatio } : {}),
        adrQuoteBasis:
          row.adr_quote_basis ??
          (override["adrQuoteBasis"] === "adr" || override["adrQuoteBasis"] === "ordinary"
            ? override["adrQuoteBasis"]
            : "unknown"),
        sharesBasis:
          row.shares_basis ??
          (override["sharesBasis"] === "security_class" ||
          override["sharesBasis"] === "issuer_total" ||
          override["sharesBasis"] === "adr" ||
          override["sharesBasis"] === "ordinary"
            ? override["sharesBasis"]
            : "unknown"),
        securityType:
          row.security_type ?? (isSecurityType(override["securityType"]) ? override["securityType"] : "other"),
        reason: row.reason,
        locked: true,
      };
    });
  }

  async saveIdentityResolution(linkId: string, resolution: IdentityResolution, actor: string): Promise<string | null> {
    return withTransaction(async (tx) => (await this.persistIdentityResolution(tx, linkId, resolution, actor)).securityId);
  }

  /** Multi-link variant: one transaction running the identical per-link
   * resolution persistence for every row, so a batch of links commits
   * atomically with the same semantics as N individual saves. */
  async saveIdentityResolutions(
    rows: readonly { linkId: string; resolution: IdentityResolution; actor: string }[],
  ): Promise<PersistedIdentityResolution[]> {
    return withTransaction(async (tx) => {
      const results: PersistedIdentityResolution[] = [];
      for (const { linkId, resolution, actor } of rows) {
        results.push(await this.persistIdentityResolution(tx, linkId, resolution, actor));
      }
      return results;
    });
  }

  private async persistIdentityResolution(
    tx: Transaction,
    linkId: string,
    resolution: IdentityResolution,
    actor: string,
  ): Promise<PersistedIdentityResolution> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${linkId}, 0))`);
    const currentResult = await tx.execute<{
      security_id: string | null;
      resolution_method: string | null;
      confidence: string | null;
      status: EquitySecuritySummary["identityStatus"];
      locked: boolean;
      evidence: unknown;
      resolved_at: string | null;
      resolved_by: string | null;
      placeholder: boolean;
    }>(sql`
      select l.security_id, l.resolution_method, l.confidence::text, l.status,
        l.locked, l.evidence, l.resolved_at, l.resolved_by,
        coalesce(s.slug like 'token-%' and s.issuer_id is null and s.identity_status <> 'resolved', false) as placeholder
      from equity_token_security_links l
      left join equity_securities s on s.id = l.security_id
      where l.id = ${linkId}
      for update of l
    `);
    const current = currentResult.rows[0];
    if (!current) throw new Error("Equity identity link not found");
    // A stale worker read must not reverse a newly committed operator decision.
    if (actor === "worker" && current.locked && current.resolution_method === "manual") {
      return { status: current.status, securityId: current.status === "resolved" ? current.security_id : null };
    }
    const currentSecurityId = current.security_id;
    const placeholderSecurityId = current.placeholder ? currentSecurityId : null;
    const priorState = {
      securityId: current.security_id,
      resolutionMethod: current.resolution_method,
      confidence: current.confidence,
      status: current.status,
      locked: current.locked,
      evidence: jsonRecord<Record<string, unknown>>(current.evidence),
      resolvedAt: asIso(current.resolved_at),
      resolvedBy: current.resolved_by,
    };
    await tx.execute(sql`
      update equity_identity_candidates
      set superseded_at = now(), updated_at = now()
      where token_link_id = ${linkId} and superseded_at is null
    `);
    let acceptedCandidateId: string | null = null;
    for (const candidate of resolution.candidates) {
      const [persistedCandidate] = await tx
        .insert(schema.equityIdentityCandidate)
        .values({
          tokenLinkId: linkId,
          provider: candidate.provider,
          providerSecurityId: candidate.providerId,
          candidate,
          score: candidate.score.toFixed(5),
          scoreComponents: candidate.components,
          contradictions: candidate.contradictions,
          reviewStatus: candidate.status,
        })
        .returning({ id: schema.equityIdentityCandidate.id });
      if (
        resolution.accepted &&
        candidate.provider === resolution.accepted.provider &&
        candidate.providerId === resolution.accepted.providerId
      ) {
        acceptedCandidateId = persistedCandidate?.id ?? null;
      }
    }
    if (!resolution.accepted) {
      await tx
        .update(schema.equityTokenSecurityLink)
        .set({
          securityId: currentSecurityId,
          resolutionMethod: resolution.method,
          confidence: null,
          status: resolution.status,
          locked: resolution.locked,
          evidence: { reason: resolution.reason, candidates: resolution.candidates.length },
          resolvedAt: null,
          resolvedBy: actor,
          updatedAt: new Date(),
        })
        .where(eq(schema.equityTokenSecurityLink.id, linkId));
      await tx.insert(schema.equityIdentityDecision).values({
        tokenLinkId: linkId,
        candidateId: null,
        securityId: currentSecurityId,
        decision: resolution.status,
        actor,
        reason: resolution.reason,
        priorState,
        nextState: {
          securityId: currentSecurityId,
          resolutionMethod: resolution.method,
          confidence: null,
          status: resolution.status,
          locked: resolution.locked,
          resolvedAt: null,
          resolvedBy: actor,
        },
        evidence: {
          method: resolution.method,
          candidateCount: resolution.candidates.length,
          accepted: false,
        },
      });
      this.invalidateCoverageCache();
      return { status: resolution.status, securityId: null };
    }

    const accepted = resolution.accepted;
    const pinned = resolution.locked && accepted.provider === "persisted" && safeUuid(accepted.providerId);
    const securityIdentityLock =
      accepted.isin ?? accepted.shareClassFigi ?? accepted.figi ?? `${accepted.provider}:${accepted.providerId}`;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`equity-security:${securityIdentityLock}`}, 0))`,
    );
    let issuerId: string | null = null;
    if (!pinned && accepted.cik) {
      const issuerResult = await tx.execute<{ id: string }>(sql`
        insert into equity_issuers (
          cik, legal_name, normalized_name, filing_regime, coverage_tier,
          coverage_reasons, created_at, updated_at
        ) values (
          ${accepted.cik}, ${accepted.name}, ${normalizeIssuerName(accepted.name)},
          'unknown', 'market_only', '["sec_data_pending"]'::jsonb, now(), now()
        )
        on conflict (cik) where cik is not null do update set
          legal_name = case when equity_issuers.sec_payload_hash is null then excluded.legal_name else equity_issuers.legal_name end,
          normalized_name = case when equity_issuers.sec_payload_hash is null then excluded.normalized_name else equity_issuers.normalized_name end,
          updated_at = now()
        returning id
      `);
      issuerId = issuerResult.rows[0]?.id ?? null;
    }

    const existing = await findSecurityForCandidate(tx, accepted);
    let securityId = existing ?? placeholderSecurityId;
    if (pinned) {
      if (!existing) throw new Error("Locked equity identity security no longer exists");
    } else if (securityId) {
      await tx
        .update(schema.equitySecurity)
        .set({
          issuerId: issuerId ?? schema.equitySecurity.issuerId,
          displayName: accepted.name,
          securityType: accepted.securityType,
          isin: accepted.isin,
          figi: accepted.figi,
          compositeFigi: accepted.compositeFigi,
          shareClassFigi: accepted.shareClassFigi,
          adrRatio: resolution.adrRatio ?? schema.equitySecurity.adrRatio,
          adrQuoteBasis:
            resolution.adrQuoteBasis === "unknown" ? schema.equitySecurity.adrQuoteBasis : resolution.adrQuoteBasis,
          sharesBasis:
            resolution.sharesBasis === "unknown" ? schema.equitySecurity.sharesBasis : resolution.sharesBasis,
          primaryTicker: accepted.ticker,
          primaryExchange: accepted.exchange,
          exchangeMic: accepted.exchangeMic,
          tradingCurrency: accepted.currency,
          countryCode: accepted.countryCode,
          identityStatus: "resolved",
          dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(schema.equitySecurity.id, securityId));
    } else {
      const inserted = await tx
        .insert(schema.equitySecurity)
        .values({
          issuerId,
          slug: securitySlug(accepted.name, accepted.providerId),
          securityType: accepted.securityType,
          displayName: accepted.name,
          isin: accepted.isin,
          figi: accepted.figi,
          compositeFigi: accepted.compositeFigi,
          shareClassFigi: accepted.shareClassFigi,
          adrRatio: resolution.adrRatio,
          adrQuoteBasis: resolution.adrQuoteBasis,
          sharesBasis: resolution.sharesBasis,
          primaryTicker: accepted.ticker,
          primaryExchange: accepted.exchange,
          exchangeMic: accepted.exchangeMic,
          tradingCurrency: accepted.currency,
          countryCode: accepted.countryCode,
          identityStatus: "resolved",
        })
        .returning({ id: schema.equitySecurity.id });
      securityId = inserted[0]?.id ?? null;
    }
    if (!securityId) throw new Error("Unable to persist resolved equity security");

    await tx
      .update(schema.equityTokenSecurityLink)
      .set({
        securityId,
        resolutionMethod: resolution.method,
        confidence: accepted.score.toFixed(5),
        status: "resolved",
        locked: resolution.locked,
        evidence: {
          reason: resolution.reason,
          evidence: accepted.evidence,
          provider: accepted.provider,
          providerId: accepted.providerId,
          ...(accepted.cikSourceProviderId ? { cikSourceProviderId: accepted.cikSourceProviderId } : {}),
        },
        resolvedAt: new Date(),
        resolvedBy: actor,
        updatedAt: new Date(),
      })
      .where(eq(schema.equityTokenSecurityLink.id, linkId));
    if (placeholderSecurityId && placeholderSecurityId !== securityId) {
      await tx.execute(sql`
        insert into equity_security_aliases (
          security_id, alias_type, value, normalized_value, source,
          valid_from, valid_to, created_at
        )
        select ${securityId}, alias_type, value, normalized_value, source,
               valid_from, valid_to, created_at
        from equity_security_aliases
        where security_id = ${placeholderSecurityId}
        on conflict (security_id, alias_type, normalized_value, source) do nothing
      `);
      await tx.execute(sql`
        delete from equity_securities s
        where s.id = ${placeholderSecurityId}
          and s.issuer_id is null
          and not exists (select 1 from equity_token_security_links l where l.security_id = s.id)
      `);
    }
    const aliases = pinned ? [] : [
      ...(accepted.ticker ? [{ aliasType: "ticker", value: accepted.ticker, source: accepted.provider }] : []),
      { aliasType: "display_name", value: accepted.name, source: accepted.provider },
      ...(accepted.isin ? [{ aliasType: "isin", value: accepted.isin, source: accepted.provider }] : []),
      ...(accepted.figi ? [{ aliasType: "figi", value: accepted.figi, source: accepted.provider }] : []),
    ];
    for (const alias of aliases) {
      await tx
        .insert(schema.equitySecurityAlias)
        .values({
          securityId,
          ...alias,
          normalizedValue: normalizeIssuerName(alias.value) || alias.value.toUpperCase(),
        })
        .onConflictDoNothing();
    }
    await tx.insert(schema.equityIdentityDecision).values({
      tokenLinkId: linkId,
      candidateId: acceptedCandidateId,
      securityId,
      decision: "resolved",
      actor,
      reason: resolution.reason,
      priorState,
      nextState: {
        securityId,
        resolutionMethod: resolution.method,
        confidence: accepted.score.toFixed(5),
        status: "resolved",
        locked: resolution.locked,
        resolvedBy: actor,
        adrRatio: resolution.adrRatio,
        adrQuoteBasis: resolution.adrQuoteBasis,
        sharesBasis: resolution.sharesBasis,
      },
      evidence: {
        method: resolution.method,
        provider: accepted.provider,
        providerId: accepted.providerId,
        candidateId: acceptedCandidateId,
        candidateCount: resolution.candidates.length,
        acceptedEvidence: accepted.evidence,
      },
    });
    this.invalidateCoverageCache();
    return { status: "resolved", securityId };
  }

  async upsertSecTickerRows(rows: readonly SecTickerRow[]): Promise<number> {
    let count = 0;
    for (const chunk of chunks(rows, 500)) {
      if (chunk.length === 0) continue;
      const persisted = await db
        .insert(schema.equitySecTicker)
        .values(
          chunk.map((row) => ({
            ...row,
            normalizedName: normalizeIssuerName(row.name),
            updatedAt: new Date(),
          })),
        )
        .onConflictDoUpdate({
          target: [schema.equitySecTicker.cik, schema.equitySecTicker.ticker],
          set: {
            exchange: sql`excluded.exchange`,
            name: sql`excluded.name`,
            normalizedName: sql`excluded.normalized_name`,
            sourceHash: sql`excluded.source_hash`,
            updatedAt: new Date(),
          },
        })
        .returning({ cik: schema.equitySecTicker.cik });
      count += persisted.length;
    }
    return count;
  }

  async getSyncState(provider: string, resourceType: string, entityId: string): Promise<ProviderSyncState | null> {
    const [row] = await db
      .select()
      .from(schema.equitySyncState)
      .where(
        and(
          eq(schema.equitySyncState.provider, provider),
          eq(schema.equitySyncState.resourceType, resourceType),
          eq(schema.equitySyncState.entityId, entityId),
        ),
      )
      .limit(1);
    return row
      ? {
          provider: row.provider,
          resourceType: row.resourceType,
          entityId: row.entityId,
          etag: row.etag,
          lastModified: row.lastModified,
          contentHash: row.contentHash,
          cursor: row.cursor,
          lastAttemptAt: row.lastAttemptAt,
          lastSuccessAt: row.lastSuccessAt,
          lastChangeAt: row.lastChangeAt,
          nextDueAt: row.nextDueAt,
          consecutiveFailures: row.consecutiveFailures,
          lastErrorCategory: row.lastErrorCategory,
        }
      : null;
  }

  async saveSyncSuccess(input: ProviderSyncState): Promise<void> {
    await this.writeSyncSuccess(db, input);
  }

  private async writeSyncSuccess(executor: Pick<Transaction, "insert">, input: ProviderSyncState): Promise<void> {
    await executor
      .insert(schema.equitySyncState)
      .values({ ...input, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: [schema.equitySyncState.provider, schema.equitySyncState.resourceType, schema.equitySyncState.entityId],
        set: {
          etag: input.etag,
          lastModified: input.lastModified,
          contentHash: input.contentHash,
          cursor: input.cursor,
          lastAttemptAt: input.lastAttemptAt,
          lastSuccessAt: input.lastSuccessAt,
          lastChangeAt: input.lastChangeAt,
          nextDueAt: input.nextDueAt,
          consecutiveFailures: 0,
          lastErrorCategory: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: new Date(),
        },
      });
  }

  async saveSyncFailure(input: {
    provider: string;
    resourceType: string;
    entityId: string;
    errorCategory: string;
    nextDueAt: Date;
    cursor?: string;
  }): Promise<void> {
    const now = new Date();
    await db
      .insert(schema.equitySyncState)
      .values({
        provider: input.provider,
        resourceType: input.resourceType,
        entityId: input.entityId,
        lastAttemptAt: now,
        nextDueAt: input.nextDueAt,
        consecutiveFailures: 1,
        lastErrorCategory: input.errorCategory,
        cursor: input.cursor,
      })
      .onConflictDoUpdate({
        target: [schema.equitySyncState.provider, schema.equitySyncState.resourceType, schema.equitySyncState.entityId],
        set: {
          lastAttemptAt: now,
          nextDueAt: input.nextDueAt,
          consecutiveFailures: sql`${schema.equitySyncState.consecutiveFailures} + 1`,
          lastErrorCategory: input.errorCategory,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        },
      });
  }

  async listDueIssuerSyncTargets(now: Date, limit: number): Promise<IssuerSyncTarget[]> {
    const result = await db.execute<{
      issuer_id: string;
      cik: string;
      security_ids: string[] | string;
      sic: string | null;
      fiscal_year_end: string | null;
      filing_regime: IssuerSyncTarget["filingRegime"];
      sync_class: IssuerSyncTarget["syncClass"];
      coverage_tier: IssuerSyncTarget["coverageTier"];
      next_due_at: string | null;
    }>(sql`
      select i.id as issuer_id, i.cik, i.sic, i.fiscal_year_end, i.filing_regime, i.coverage_tier, sync.next_due_at,
             case
               when bool_or(coalesce(p.watchlist_count > 0 or p.hot_until > ${now}, false)) then 'hot'
               when i.coverage_tier in ('unsupported', 'market_only') then 'cold'
               else 'warm'
             end as sync_class,
             array_agg(distinct s.id)::text[] as security_ids
      from equity_issuers i
      join equity_securities s on s.issuer_id = i.id and s.identity_status = 'resolved'
      left join equity_popularity p on p.security_id = s.id
      left join equity_sync_state sync
        on sync.provider = 'sec' and sync.resource_type = 'submissions' and sync.entity_id = i.id::text
      where i.cik is not null
        and exists (
          select 1
          from equity_token_security_links active_link
          join chain_token_registry active_token
            on active_token.chain_id = active_link.chain_id
           and lower(active_token.address) = active_link.token_address
          where active_link.security_id = s.id
            and active_token.source_type = 'rhj'
            and active_token.asset_status = 'active'
        )
        and (sync.next_due_at is null or sync.next_due_at <= ${now})
      group by i.id, i.cik, i.sic, i.fiscal_year_end, i.filing_regime, i.coverage_tier, sync.next_due_at
      order by sync.next_due_at asc nulls first, i.id
      limit ${Math.max(1, Math.min(limit, 10_000))}
    `);
    return result.rows.map((row) => ({
      issuerId: row.issuer_id,
      cik: row.cik,
      securityIds: jsonArray<string>(row.security_ids),
      sic: row.sic,
      fiscalYearEnd: row.fiscal_year_end,
      filingRegime: row.filing_regime,
      syncClass: row.sync_class,
      coverageTier: row.coverage_tier,
      dueAt: row.next_due_at ? new Date(row.next_due_at) : null,
    }));
  }

  async getIssuerSyncTarget(issuerId: string): Promise<IssuerSyncTarget | null> {
    const result = await db.execute<{
      issuer_id: string;
      cik: string;
      security_ids: string[];
      sic: string | null;
      fiscal_year_end: string | null;
      filing_regime: IssuerSyncTarget["filingRegime"];
      sync_class: IssuerSyncTarget["syncClass"];
      coverage_tier: IssuerSyncTarget["coverageTier"];
    }>(sql`
      select i.id as issuer_id, i.cik, i.sic, i.fiscal_year_end, i.filing_regime, i.coverage_tier,
             case
               when bool_or(coalesce(p.watchlist_count > 0 or p.hot_until > now(), false)) then 'hot'
               when i.coverage_tier in ('unsupported', 'market_only') then 'cold'
               else 'warm'
             end as sync_class,
             coalesce(array_agg(distinct s.id) filter (where s.id is not null), '{}')::text[] as security_ids
      from equity_issuers i
      left join equity_securities s
        on s.issuer_id = i.id
       and s.identity_status = 'resolved'
       and exists (
         select 1
         from equity_token_security_links active_link
         join chain_token_registry active_token
           on active_token.chain_id = active_link.chain_id
          and lower(active_token.address) = active_link.token_address
         where active_link.security_id = s.id
           and active_token.source_type = 'rhj'
           and active_token.asset_status = 'active'
       )
      left join equity_popularity p on p.security_id = s.id
      where i.id = ${issuerId} and i.cik is not null and s.id is not null
      group by i.id, i.cik, i.sic, i.fiscal_year_end, i.filing_regime, i.coverage_tier
    `);
    const row = result.rows[0];
    return row
      ? {
          issuerId: row.issuer_id,
          cik: row.cik,
          securityIds: jsonArray<string>(row.security_ids),
          sic: row.sic,
          fiscalYearEnd: row.fiscal_year_end,
          filingRegime: row.filing_regime,
          syncClass: row.sync_class,
          coverageTier: row.coverage_tier,
          dueAt: null,
        }
      : null;
  }

  async listDueCompanyFactsIssuerIds(now: Date, limit: number, syncVersion: string): Promise<string[]> {
    const result = await db.execute<{ issuer_id: string }>(sql`
      select i.id as issuer_id
      from equity_issuers i
      join equity_securities s on s.issuer_id = i.id and s.identity_status = 'resolved'
      left join equity_sync_state sync
        on sync.provider = 'sec' and sync.resource_type = 'company_facts' and sync.entity_id = i.id::text
      where i.cik is not null
        and i.filing_regime not in ('fund', 'private')
        and exists (
          select 1
          from equity_token_security_links active_link
          join chain_token_registry active_token
            on active_token.chain_id = active_link.chain_id
           and lower(active_token.address) = active_link.token_address
          where active_link.security_id = s.id
            and active_token.source_type = 'rhj'
            and active_token.asset_status = 'active'
        )
        and (
          sync.next_due_at is null
          or sync.next_due_at <= ${now}
          or (sync.consecutive_failures = 0
              and sync.cursor is distinct from ${syncVersion}
              and sync.cursor is distinct from ${EMPTY_COMPANY_FACTS_SYNC_VERSION})
        )
      group by i.id, sync.next_due_at
      order by sync.next_due_at asc nulls first, i.id
      limit ${Math.max(1, Math.min(limit, 10_000))}
    `);
    return result.rows.map((row) => row.issuer_id);
  }

  async listNormalizationRepairTargets(
    normalizerVersion: string,
    limit: number,
  ): Promise<
    Array<{
      issuerId: string;
      sourcePayloadHash: string;
    }>
  > {
    const result = await db.execute<{ issuer_id: string; source_payload_hash: string }>(sql`
      select company_facts.entity_id as issuer_id,
             company_facts.content_hash as source_payload_hash
      from equity_sync_state company_facts
      join equity_issuers issuer on issuer.id::text = company_facts.entity_id
      left join equity_sync_state normalization
        on normalization.provider = 'derived'
       and normalization.resource_type = 'normalization'
       and normalization.entity_id = company_facts.entity_id
      where company_facts.provider = 'sec'
        and company_facts.resource_type = 'company_facts'
        and company_facts.last_success_at is not null
        and company_facts.content_hash is not null
        and (
          company_facts.cursor = ${EMPTY_COMPANY_FACTS_SYNC_VERSION}
          or exists (
            select 1 from equity_xbrl_facts fact
            where fact.issuer_id = issuer.id
              and fact.source_payload_hash = company_facts.content_hash
          )
        )
        and (
          normalization.content_hash is distinct from company_facts.content_hash
          or normalization.cursor is distinct from ${normalizerVersion}
          or normalization.last_success_at is null
        )
      order by company_facts.last_success_at asc, company_facts.entity_id
      limit ${Math.max(1, Math.min(limit, 10_000))}
    `);
    return result.rows.map((row) => ({
      issuerId: row.issuer_id,
      sourcePayloadHash: row.source_payload_hash,
    }));
  }

  async listMetricRebuildSecurityIds(
    snapshotDate: string,
    calculatorVersion: string,
    limit: number,
  ): Promise<string[]> {
    const result = await db.execute<{ security_id: string }>(sql`
      select s.id as security_id
      from equity_securities s
      where exists (
          select 1
          from equity_token_security_links active_link
          join chain_token_registry active_token
            on active_token.chain_id = active_link.chain_id
           and lower(active_token.address) = active_link.token_address
          where active_link.security_id = s.id
            and active_token.source_type = 'rhj'
            and active_token.asset_status = 'active'
        )
        and not exists (
          select 1 from equity_metric_snapshots snapshot
          where snapshot.security_id = s.id
            and snapshot.snapshot_date = ${snapshotDate}::date
            and snapshot.calculator_version = ${calculatorVersion}
        )
      order by s.id
      limit ${Math.max(1, Math.min(limit, 10_000))}
    `);
    return result.rows.map((row) => row.security_id);
  }

  async updateIssuerFromSec(input: {
    issuerId: string;
    legalName: string;
    entityType: string | null;
    sic: string | null;
    sicDescription: string | null;
    fiscalYearEnd: string | null;
    stateOfIncorporation: string | null;
    filingRegime: IssuerSyncTarget["filingRegime"];
    sourcePayloadHash: string;
    syncedAt: Date;
  }): Promise<void> {
    const changed = await withTransaction(async (tx) => {
      await lockIssuerNormalization(tx, input.issuerId);
      const [current] = await tx
        .select({
          sic: schema.equityIssuer.sic,
          fiscalYearEnd: schema.equityIssuer.fiscalYearEnd,
          filingRegime: schema.equityIssuer.filingRegime,
          secPayloadHash: schema.equityIssuer.secPayloadHash,
        })
        .from(schema.equityIssuer)
        .where(eq(schema.equityIssuer.id, input.issuerId))
        .for("update");
      if (!current) return false;
      if (current.secPayloadHash === input.sourcePayloadHash) {
        await tx
          .update(schema.equityIssuer)
          .set({ lastSecSyncAt: input.syncedAt })
          .where(eq(schema.equityIssuer.id, input.issuerId));
        return false;
      }
      await tx
        .update(schema.equityIssuer)
        .set({
          legalName: input.legalName,
          normalizedName: normalizeIssuerName(input.legalName),
          entityType: input.entityType,
          sic: input.sic,
          sicDescription: input.sicDescription,
          sector: sectorForSic(input.sic),
          fiscalYearEnd: input.fiscalYearEnd,
          stateOfIncorporation: input.stateOfIncorporation,
          filingRegime: input.filingRegime,
          secPayloadHash: input.sourcePayloadHash,
          lastSecSyncAt: input.syncedAt,
          dataVersion: sql`${schema.equityIssuer.dataVersion} + 1`,
          updatedAt: input.syncedAt,
        })
        .where(eq(schema.equityIssuer.id, input.issuerId));
      if (
        current.sic !== input.sic ||
        current.fiscalYearEnd !== input.fiscalYearEnd ||
        current.filingRegime !== input.filingRegime
      ) {
        await tx
          .update(schema.equitySyncState)
          .set({ cursor: null })
          .where(and(
            eq(schema.equitySyncState.provider, "derived"),
            eq(schema.equitySyncState.resourceType, "normalization"),
            eq(schema.equitySyncState.entityId, input.issuerId),
          ));
      }
      return true;
    });
    if (changed) this.invalidateCoverageCache();
  }

  async upsertFilings(rows: readonly FilingUpsert[]): Promise<{ filingIds: string[]; changedAccessions: string[] }> {
    if (rows.length === 0) return { filingIds: [], changedAccessions: [] };
    return withTransaction(async (tx) => {
      const filingIds: string[] = [];
      const changedAccessions: string[] = [];
      const changedIssuerIds = new Set<string>();

      // One batched existence read instead of one SELECT per row: the unique
      // key is (issuer_id, accession_number), so a single query over the
      // batch's issuers + accessions yields every existing row, and the map
      // below filters to the exact pairs.
      const issuers = [...new Set(rows.map((row) => row.issuerId))];
      const accessions = [...new Set(rows.map((row) => row.accessionNumber))];
      const existingRows = await tx
        .select({ id: schema.equityFiling.id, issuerId: schema.equityFiling.issuerId, accessionNumber: schema.equityFiling.accessionNumber, metadataHash: schema.equityFiling.metadataHash })
        .from(schema.equityFiling)
        .where(and(inArray(schema.equityFiling.issuerId, issuers), inArray(schema.equityFiling.accessionNumber, accessions)));
      const existingByPair = new Map(existingRows.map((row) => [`${row.issuerId}:${row.accessionNumber}`, row]));

      const persisted = await tx
        .insert(schema.equityFiling)
        .values(
          rows.map((row) => ({
            issuerId: row.issuerId,
            accessionNumber: row.accessionNumber,
            displayAccession: row.displayAccession,
            form: row.form,
            baseForm: row.baseForm,
            amendment: row.amendment,
            category: row.category,
            filedDate: row.filedDate,
            reportDate: row.reportDate,
            acceptedAt: row.acceptedAt ? new Date(row.acceptedAt) : null,
            primaryDocument: row.primaryDocument,
            fileNumber: row.fileNumber,
            filmNumber: row.filmNumber,
            items: row.items,
            inlineXbrl: row.inlineXbrl,
            sourceUrl: row.sourceUrl,
            archivePath: row.archivePath,
            metadataHash: row.metadataHash,
            contentState: "metadata_only" as const,
            sourceRetrievedAt: new Date(),
          })),
        )
        .onConflictDoUpdate({
          target: [schema.equityFiling.issuerId, schema.equityFiling.accessionNumber],
          set: {
            displayAccession: sql`excluded.display_accession`,
            form: sql`excluded.form`,
            baseForm: sql`excluded.base_form`,
            amendment: sql`excluded.amendment`,
            category: sql`excluded.category`,
            filedDate: sql`excluded.filed_date`,
            reportDate: sql`excluded.report_date`,
            acceptedAt: sql`excluded.accepted_at`,
            primaryDocument: sql`excluded.primary_document`,
            fileNumber: sql`excluded.file_number`,
            filmNumber: sql`excluded.film_number`,
            items: sql`excluded.items`,
            inlineXbrl: sql`excluded.inline_xbrl`,
            sourceUrl: sql`excluded.source_url`,
            archivePath: sql`excluded.archive_path`,
            metadataHash: sql`excluded.metadata_hash`,
            sourceRetrievedAt: new Date(),
            updatedAt: new Date(),
          },
        })
        .returning({ id: schema.equityFiling.id, issuerId: schema.equityFiling.issuerId, accessionNumber: schema.equityFiling.accessionNumber });
      const persistedByPair = new Map(persisted.map((item) => [`${item.issuerId}:${item.accessionNumber}`, item]));

      const outboxRows: Array<typeof schema.equityIngestionOutbox.$inferInsert> = [];
      const eventRows: Array<typeof schema.equityEvent.$inferInsert> = [];
      for (const row of rows) {
        const existing = existingByPair.get(`${row.issuerId}:${row.accessionNumber}`);
        const changed = !existing || existing.metadataHash !== row.metadataHash;
        const persistedRow = persistedByPair.get(`${row.issuerId}:${row.accessionNumber}`);
        if (!persistedRow) throw new Error("Unable to persist SEC filing metadata");
        filingIds.push(persistedRow.id);
        if (changed) {
          changedAccessions.push(row.accessionNumber);
          changedIssuerIds.add(row.issuerId);
          outboxRows.push({
            eventType: "filing.discovered",
            aggregateId: persistedRow.id,
            idempotencyKey: `filing.discovered:${persistedRow.id}:${row.metadataHash}`,
            payload: {
              filingId: persistedRow.id,
              issuerId: row.issuerId,
              accessionNumber: row.accessionNumber,
              category: row.category,
            },
          });
          eventRows.push({
            issuerId: row.issuerId,
            eventType: "filing",
            occurredAt: new Date(`${row.filedDate}T00:00:00.000Z`),
            announcedAt: row.acceptedAt ? new Date(row.acceptedAt) : null,
            title: `${row.form} filed with the SEC`,
            summary: row.items.length > 0 ? `Items: ${row.items.join(", ")}` : null,
            confidence: "1",
            estimated: false,
            sourceFilingId: persistedRow.id,
            deduplicationKey: `filing:${row.issuerId}:${row.accessionNumber}`,
            payload: { form: row.form, items: row.items },
          });
          if (row.baseForm === "8-K") {
            eventRows.push({
              issuerId: row.issuerId,
              eventType: "material_8k",
              occurredAt: new Date(`${row.filedDate}T00:00:00.000Z`),
              announcedAt: row.acceptedAt ? new Date(row.acceptedAt) : null,
              title: "Material current report filed",
              summary: row.items.length > 0 ? `Items: ${row.items.join(", ")}` : null,
              confidence: "1",
              estimated: false,
              sourceFilingId: persistedRow.id,
              deduplicationKey: `material-8k:${row.issuerId}:${row.accessionNumber}`,
              payload: { form: row.form, items: row.items },
            });
          }
          if (row.baseForm === "8-K" && row.items.includes("2.02")) {
            eventRows.push({
              issuerId: row.issuerId,
              eventType: "earnings_release",
              occurredAt: new Date(`${row.filedDate}T00:00:00.000Z`),
              announcedAt: row.acceptedAt ? new Date(row.acceptedAt) : null,
              title: "Results of operations disclosed",
              summary: "SEC Item 2.02 was reported; inspect the filing and exhibits for the issuer's actual release.",
              confidence: "1",
              estimated: false,
              sourceFilingId: persistedRow.id,
              deduplicationKey: `earnings-release:${row.issuerId}:${row.accessionNumber}`,
              payload: { form: row.form, items: row.items },
            });
          }
        }
      }
      for (const chunk of chunks(outboxRows, 500)) {
        await tx.insert(schema.equityIngestionOutbox).values(chunk).onConflictDoNothing();
      }
      for (const chunk of chunks(eventRows, 500)) {
        await tx.insert(schema.equityEvent).values(chunk).onConflictDoNothing();
      }
      if (changedIssuerIds.size > 0) {
        const issuerIds = [...changedIssuerIds];
        await tx
          .update(schema.equityIssuer)
          .set({
            dataVersion: sql`${schema.equityIssuer.dataVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(inArray(schema.equityIssuer.id, issuerIds));
        await tx
          .update(schema.equitySecurity)
          .set({
            dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(inArray(schema.equitySecurity.issuerId, issuerIds));
      }
      return { filingIds, changedAccessions };
    });
  }

  async getFilingById(filingId: string): Promise<EquityFiling | null> {
    const [row] = await db.select().from(schema.equityFiling).where(eq(schema.equityFiling.id, filingId)).limit(1);
    return row ? mapFiling(row) : null;
  }

  /** Many filings by id in one query (N+1 fix for the reconcile outbox). */
  async getFilingsByIds(filingIds: readonly string[]): Promise<Map<string, EquityFiling>> {
    const ids = [...new Set(filingIds.filter(Boolean))];
    const byId = new Map<string, EquityFiling>();
    if (ids.length === 0) return byId;
    const rows = await db.select().from(schema.equityFiling).where(inArray(schema.equityFiling.id, ids));
    for (const row of rows) byId.set(row.id, mapFiling(row));
    return byId;
  }

  async isFilingContentEligible(filingId: string): Promise<boolean> {
    const result = await this.filingsContentEligibility([filingId]);
    return result.get(filingId) ?? false;
  }

  /**
   * Content-eligibility for many filings in one pass (N+1 fix for the 15-min
   * reconcile outbox): loads the filings + newer-filing counts per issuer in a
   * handful of queries instead of one correlated query per filing.
   */
  async filingsContentEligibility(filingIds: readonly string[]): Promise<Map<string, boolean>> {
    const ids = [...new Set(filingIds.filter(Boolean))];
    const eligible = new Map<string, boolean>();
    if (ids.length === 0) return eligible;
    const filings = await db
      .select({
        id: schema.equityFiling.id,
        issuerId: schema.equityFiling.issuerId,
        contentState: schema.equityFiling.contentState,
        baseForm: schema.equityFiling.baseForm,
        filedDate: schema.equityFiling.filedDate,
        accessionNumber: schema.equityFiling.accessionNumber,
        items: schema.equityFiling.items,
      })
      .from(schema.equityFiling)
      .where(inArray(schema.equityFiling.id, ids));
    if (filings.length === 0) return eligible;

    const [retentionRows, newerResult] = await Promise.all([
      db
        .select({ filingId: schema.equityFilingDocument.filingId })
        .from(schema.equityFilingDocument)
        .where(
          and(
            inArray(schema.equityFilingDocument.filingId, ids),
            eq(schema.equityFilingDocument.extractionError, "retention_pruned"),
          ),
        ),
      db.execute<{ filing_id: string; annual: number; quarterly: number; current8k: number }>(sql`
        select
          f.id as filing_id,
          count(newer.id) filter (where newer.base_form in ('10-K', '20-F', '40-F'))::int as annual,
          count(newer.id) filter (where newer.base_form = '10-Q')::int as quarterly,
          count(newer.id) filter (where newer.base_form in ('8-K', '6-K'))::int as current8k
        from equity_filings f
        left join equity_filings newer
          on newer.issuer_id = f.issuer_id
         and (newer.filed_date, newer.accession_number) > (f.filed_date, f.accession_number)
        where f.id in (${sqlUuidList(ids)})
        group by f.id
      `),
    ]);
    const retentionByFiling = new Set(retentionRows.map((row) => row.filingId));
    type FilingNewerCounts = { annual: number; quarterly: number; current8k: number };
    const newerByFiling = new Map<string, FilingNewerCounts>(
      newerResult.rows.map((row) => [
        row.filing_id,
        { annual: row.annual, quarterly: row.quarterly, current8k: row.current8k },
      ]),
    );

    for (const filing of filings) {
      if (filing.contentState !== "metadata_only") {
        eligible.set(filing.id, false);
        continue;
      }
      if (retentionByFiling.has(filing.id)) {
        eligible.set(filing.id, false);
        continue;
      }
      const counts = newerByFiling.get(filing.id) ?? { annual: 0, quarterly: 0, current8k: 0 };
      let result: boolean;
      if (filing.baseForm === "10-K" || filing.baseForm === "20-F" || filing.baseForm === "40-F") {
        result = counts.annual < 2;
      } else if (filing.baseForm === "10-Q") {
        result = counts.quarterly < 8;
      } else if (
        (filing.baseForm === "8-K" || filing.baseForm === "6-K") &&
        (filing.baseForm === "6-K" || filing.items.includes("2.02") || filing.items.includes("7.01") || filing.items.includes("8.01"))
      ) {
        result = counts.current8k < 24;
      } else {
        result = false;
      }
      eligible.set(filing.id, result);
    }
    return eligible;
  }

  async listFilingContentRepairs(
    processingVersion: string,
    limit: number,
  ): Promise<{
    filingIds: string[];
    extractDocumentIds: string[];
    indexDocumentIds: string[];
  }> {
    const filingResult = await db.execute<{ id: string }>(sql`
      select f.id
      from equity_filings f
      where f.content_state = 'metadata_only'
        and not exists (
          select 1 from equity_sync_state failed_sync
          where failed_sync.provider = 'sec'
            and failed_sync.resource_type = 'filing_documents'
            and failed_sync.entity_id = f.id::text
            and failed_sync.consecutive_failures > 0
            and (
              failed_sync.last_error_category not in ('provider_unavailable', 'rate_limited', 'unknown_retry')
              or failed_sync.next_due_at > now()
            )
        )
        and not exists (
          select 1 from equity_filing_documents retained
          where retained.filing_id = f.id and retained.extraction_error = 'retention_pruned'
        )
        and case
          when f.base_form in ('10-K', '20-F', '40-F') then (
            select count(*) from equity_filings newer
            where newer.issuer_id = f.issuer_id
              and newer.base_form in ('10-K', '20-F', '40-F')
              and (newer.filed_date, newer.accession_number) > (f.filed_date, f.accession_number)
          ) < 2
          when f.base_form = '10-Q' then (
            select count(*) from equity_filings newer
            where newer.issuer_id = f.issuer_id and newer.base_form = '10-Q'
              and (newer.filed_date, newer.accession_number) > (f.filed_date, f.accession_number)
          ) < 8
          when f.base_form in ('8-K', '6-K')
            and (f.base_form = '6-K' or f.items ?| array['2.02', '7.01', '8.01']::text[]) then (
              select count(*) from equity_filings newer
              where newer.issuer_id = f.issuer_id and newer.base_form in ('8-K', '6-K')
                and (newer.filed_date, newer.accession_number) > (f.filed_date, f.accession_number)
            ) < 24
          else false
        end
      order by f.filed_date desc, f.accession_number desc
      limit ${limit}
    `);
    const documentResult = await db.execute<{
      id: string;
      extraction_status: string;
      sanitized_text: string | null;
    }>(sql`
      select id, extraction_status, sanitized_text
      from equity_filing_documents
      where (
          extraction_status = 'pending'
          or (extraction_status = 'available' and extraction_version is distinct from ${processingVersion})
        )
        and (compressed_text is not null or storage_key is not null)
      order by updated_at asc
      limit ${limit}
    `);
    return {
      filingIds: filingResult.rows.map((row) => row.id),
      extractDocumentIds: documentResult.rows
        .filter((row) => row.extraction_status === "available" || row.sanitized_text === null)
        .map((row) => row.id),
      indexDocumentIds: documentResult.rows
        .filter((row) => row.extraction_status === "pending" && row.sanitized_text !== null)
        .map((row) => row.id),
    };
  }

  async getFilingIngestionTarget(filingId: string): Promise<{
    filing: EquityFiling;
    issuerId: string;
    cik: string;
    primaryDocument: string | null;
  } | null> {
    const rows = await db
      .select({ filing: schema.equityFiling, cik: schema.equityIssuer.cik })
      .from(schema.equityFiling)
      .innerJoin(schema.equityIssuer, eq(schema.equityIssuer.id, schema.equityFiling.issuerId))
      .where(and(eq(schema.equityFiling.id, filingId), sql`${schema.equityIssuer.cik} is not null`))
      .limit(1);
    const row = rows[0];
    if (!row?.cik) return null;
    return {
      filing: mapFiling(row.filing),
      issuerId: row.filing.issuerId,
      cik: row.cik,
      primaryDocument: row.filing.primaryDocument,
    };
  }

  async markFilingFetchFailure(filingId: string, state: "failed" | "too_large"): Promise<void> {
    await withTransaction(async (tx) => {
      const [filing] = await tx
        .update(schema.equityFiling)
        .set({ contentState: state, updatedAt: new Date() })
        .where(
          and(
            eq(schema.equityFiling.id, filingId),
            inArray(schema.equityFiling.contentState, ["metadata_only", "queued", "failed", "too_large"]),
          ),
        )
        .returning({ issuerId: schema.equityFiling.issuerId });
      if (!filing) return;
      await tx
        .update(schema.equityIssuer)
        .set({
          dataVersion: sql`${schema.equityIssuer.dataVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(schema.equityIssuer.id, filing.issuerId));
      await tx
        .update(schema.equitySecurity)
        .set({
          dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(schema.equitySecurity.issuerId, filing.issuerId));
    });
  }

  async hasRetainedSecData(resource: "ticker_index" | "submissions" | "company_facts", entityId: string, hash: string): Promise<boolean> {
    if (resource === "ticker_index") return (await db.select({ cik: schema.equitySecTicker.cik }).from(schema.equitySecTicker).where(eq(schema.equitySecTicker.sourceHash, hash)).limit(1)).length > 0;
    if (resource === "company_facts") return (await db.select({ id: schema.equityXbrlFact.id }).from(schema.equityXbrlFact).where(and(eq(schema.equityXbrlFact.issuerId, entityId), eq(schema.equityXbrlFact.sourcePayloadHash, hash))).limit(1)).length > 0;
    return (await db.select({ id: schema.equityFiling.id }).from(schema.equityFiling).innerJoin(schema.equityIssuer, eq(schema.equityIssuer.id, schema.equityFiling.issuerId)).where(and(eq(schema.equityIssuer.id, entityId), eq(schema.equityIssuer.secPayloadHash, hash))).limit(1)).length > 0;
  }

  async getFilingManifest(filingId: string): Promise<unknown> {
    const [row] = await db.select({ manifest: schema.equityFiling.documentManifest }).from(schema.equityFiling).where(eq(schema.equityFiling.id, filingId));
    return row?.manifest ?? null;
  }

  async saveFilingManifest(filingId: string, manifest: unknown): Promise<void> {
    await db.update(schema.equityFiling).set({ documentManifest: manifest }).where(eq(schema.equityFiling.id, filingId));
  }

  async findRetainedFilingDocument(filingId: string, sourceUrl: string) {
    const [row] = await db.select({ id: schema.equityFilingDocument.id }).from(schema.equityFilingDocument)
      .where(and(eq(schema.equityFilingDocument.filingId, filingId), eq(schema.equityFilingDocument.sourceUrl, sourceUrl))).limit(1);
    return row ? this.getFilingDocumentForExtraction(row.id) : null;
  }

  async upsertFilingDocuments(rows: readonly FilingDocumentUpsert[]): Promise<string[]> {
    return withTransaction(async (tx) => {
      const preserved = sql`equity_filing_documents.content_hash = excluded.content_hash and equity_filing_documents.extraction_status = 'available' and equity_filing_documents.extraction_version = ${FILING_DOCUMENT_PROCESSING_VERSION}`;
      const touchedIds: string[] = [];
      const pendingIds: string[] = [];
      // Multi-row upsert in bounded chunks: document rows carry up to
      // max_document_bytes of compressed text, so a single statement over a
      // whole filing could grow very large.
      for (const chunk of chunks(rows, 20)) {
        if (chunk.length === 0) continue;
        const persisted = await tx
          .insert(schema.equityFilingDocument)
          .values(chunk)
          .onConflictDoUpdate({
            target: [
              schema.equityFilingDocument.filingId,
              schema.equityFilingDocument.sequence,
              schema.equityFilingDocument.filename,
            ],
            set: {
              documentType: sql`excluded.document_type`,
              description: sql`excluded.description`,
              sourceUrl: sql`excluded.source_url`,
              byteSize: sql`excluded.byte_size`,
              mimeType: sql`excluded.mime_type`,
              contentHash: sql`excluded.content_hash`,
              storageKey: sql`excluded.storage_key`,
              compressedText: sql`excluded.compressed_text`,
              sanitizedText: sql`case when ${preserved} then equity_filing_documents.sanitized_text else null end`,
              extractionStatus: sql`case when ${preserved} then equity_filing_documents.extraction_status else excluded.extraction_status end`,
              extractionVersion: sql`case when ${preserved} then equity_filing_documents.extraction_version else excluded.extraction_version end`,
              extractionError: sql`case when ${preserved} then equity_filing_documents.extraction_error else excluded.extraction_error end`,
              retrievedAt: sql`excluded.retrieved_at`,
              updatedAt: new Date(),
            },
          })
          .returning({ id: schema.equityFilingDocument.id, extractionStatus: schema.equityFilingDocument.extractionStatus });
        for (const persistedRow of persisted) {
          if (persistedRow.extractionStatus !== "available") touchedIds.push(persistedRow.id);
          if (persistedRow.extractionStatus === "pending") pendingIds.push(persistedRow.id);
        }
      }
      if (touchedIds.length > 0) {
        await tx.delete(schema.equityDocumentChunk).where(inArray(schema.equityDocumentChunk.documentId, touchedIds));
      }
      if (rows.length > 0) {
        const filingIds = [...new Set(rows.map((row) => row.filingId))];
        await tx.execute(sql`
          update equity_filings filing
          set content_state = case
                when exists (
                  select 1 from equity_filing_documents document
                  where document.filing_id = filing.id and document.extraction_status = 'available'
                ) then 'available'::equity_content_state
                when exists (
                  select 1 from equity_filing_documents document
                  where document.filing_id = filing.id and document.extraction_status = 'pending'
                ) then 'queued'::equity_content_state
                when exists (
                  select 1 from equity_filing_documents document
                  where document.filing_id = filing.id and document.extraction_status = 'too_large'
                ) then 'too_large'::equity_content_state
                else 'failed'::equity_content_state
              end,
              updated_at = now()
          where filing.id in (${sqlUuidList(filingIds)})
        `);
        const issuerResult = await tx
          .selectDistinct({ issuerId: schema.equityFiling.issuerId })
          .from(schema.equityFiling)
          .where(inArray(schema.equityFiling.id, filingIds));
        const issuerIds = issuerResult.map((row) => row.issuerId);
        if (issuerIds.length > 0) {
          await tx
            .update(schema.equityIssuer)
            .set({ dataVersion: sql`${schema.equityIssuer.dataVersion} + 1`, updatedAt: new Date() })
            .where(inArray(schema.equityIssuer.id, issuerIds));
          await tx
            .update(schema.equitySecurity)
            .set({ dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`, updatedAt: new Date() })
            .where(inArray(schema.equitySecurity.issuerId, issuerIds));
        }
      }
      return pendingIds;
    });
  }

  async getFilingDocumentForExtraction(documentId: string): Promise<{
    id: string;
    issuerId: string;
    filingId: string;
    sourceUrl: string;
    contentHash: string | null;
    extractionVersion: string | null;
    extractionStatus: string;
    compressedText: string | null;
    storageKey: string | null;
    sanitizedText: string | null;
    mimeType: string | null;
    form: string;
  } | null> {
    const rows = await db
      .select({
        id: schema.equityFilingDocument.id,
        issuerId: schema.equityFiling.issuerId,
        filingId: schema.equityFilingDocument.filingId,
        sourceUrl: schema.equityFilingDocument.sourceUrl,
        contentHash: schema.equityFilingDocument.contentHash,
        extractionVersion: schema.equityFilingDocument.extractionVersion,
        extractionStatus: schema.equityFilingDocument.extractionStatus,
        compressedText: schema.equityFilingDocument.compressedText,
        storageKey: schema.equityFilingDocument.storageKey,
        sanitizedText: schema.equityFilingDocument.sanitizedText,
        mimeType: schema.equityFilingDocument.mimeType,
        form: schema.equityFiling.form,
      })
      .from(schema.equityFilingDocument)
      .innerJoin(schema.equityFiling, eq(schema.equityFiling.id, schema.equityFilingDocument.filingId))
      .where(eq(schema.equityFilingDocument.id, documentId))
      .limit(1);
    return rows[0] ?? null;
  }

  async replaceDocumentChunks(documentId: string, rows: readonly DocumentChunkUpsert[]): Promise<void> {
    await withTransaction(async (tx) => {
      await tx.delete(schema.equityDocumentChunk).where(eq(schema.equityDocumentChunk.documentId, documentId));
      for (const chunk of chunks(rows, 250)) {
        if (chunk.length > 0) await tx.insert(schema.equityDocumentChunk).values(chunk);
      }
    });
  }

  async updateDocumentExtraction(input: {
    documentId: string;
    status: FilingDocumentUpsert["extractionStatus"];
    version: string;
    error: string | null;
    sanitizedText: string | null;
  }): Promise<void> {
    await withTransaction(async (tx) => {
      const [document] = await tx
        .update(schema.equityFilingDocument)
        .set({
          extractionStatus: input.status,
          extractionVersion: input.version,
          extractionError: input.error,
          sanitizedText: input.sanitizedText,
          updatedAt: new Date(),
        })
        .where(eq(schema.equityFilingDocument.id, input.documentId))
        .returning({ filingId: schema.equityFilingDocument.filingId });
      if (!document) return;
      const states = await tx
        .select({ status: schema.equityFilingDocument.extractionStatus })
        .from(schema.equityFilingDocument)
        .where(eq(schema.equityFilingDocument.filingId, document.filingId));
      const contentState = states.some((row) => row.status === "available")
        ? "available"
        : states.some((row) => row.status === "pending")
          ? "queued"
          : states.some((row) => row.status === "too_large")
            ? "too_large"
            : "failed";
      await tx
        .update(schema.equityFiling)
        .set({ contentState, updatedAt: new Date() })
        .where(eq(schema.equityFiling.id, document.filingId));
      const [filing] = await tx
        .select({ issuerId: schema.equityFiling.issuerId })
        .from(schema.equityFiling)
        .where(eq(schema.equityFiling.id, document.filingId))
        .limit(1);
      if (filing) {
        await tx
          .update(schema.equityIssuer)
          .set({ dataVersion: sql`${schema.equityIssuer.dataVersion} + 1`, updatedAt: new Date() })
          .where(eq(schema.equityIssuer.id, filing.issuerId));
        await tx
          .update(schema.equitySecurity)
          .set({ dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`, updatedAt: new Date() })
          .where(eq(schema.equitySecurity.issuerId, filing.issuerId));
      }
    });
  }

  async saveCompanyFactsSync(
    previous: ProviderSyncState | null,
    state: ProviderSyncState & { contentHash: string },
    rows: readonly XbrlFactUpsert[] | null,
  ): Promise<number | null> {
    return withTransaction(async (tx) => {
      const { entityId: issuerId, contentHash: sourcePayloadHash } = state;
      await lockIssuerNormalization(tx, issuerId);
      const [current] = await tx
        .select({ contentHash: schema.equitySyncState.contentHash, cursor: schema.equitySyncState.cursor })
        .from(schema.equitySyncState)
        .where(and(
          eq(schema.equitySyncState.provider, "sec"),
          eq(schema.equitySyncState.resourceType, "company_facts"),
          eq(schema.equitySyncState.entityId, issuerId),
        ))
        .for("update");
      if (
        (current?.contentHash ?? null) !== (previous?.contentHash ?? null) ||
        (current?.cursor ?? null) !== (previous?.cursor ?? null)
      )
        return null;
      if (rows === null) {
        await this.writeSyncSuccess(tx, state);
        return 0;
      }
      // The hash identifies SEC bytes, not decoded values. Replace the entire
      // representation so stale rounded values cannot coexist with exact ones.
      // Publish the validators and hash only once all replacement rows are durable.
      await tx.delete(schema.equityXbrlFact).where(
        and(eq(schema.equityXbrlFact.issuerId, issuerId), eq(schema.equityXbrlFact.sourcePayloadHash, sourcePayloadHash)),
      );
      let count = 0;
      for (const chunk of chunks(rows, 500)) {
        const persisted = await tx
          .insert(schema.equityXbrlFact)
          .values(chunk.map((row) => ({ ...row, segmentHash: sha256(row.segment ?? {}) })))
          .onConflictDoNothing()
          .returning({ id: schema.equityXbrlFact.id });
        count += persisted.length;
      }
      await this.writeSyncSuccess(tx, state);
      return count;
    });
  }

  async listXbrlFacts(issuerId: string, sourcePayloadHash: string): Promise<XbrlFactUpsert[]> {
    const rows = await db
      .select()
      .from(schema.equityXbrlFact)
      .where(
        and(
          eq(schema.equityXbrlFact.issuerId, issuerId),
          eq(schema.equityXbrlFact.sourcePayloadHash, sourcePayloadHash),
        ),
      )
      .orderBy(asc(schema.equityXbrlFact.periodEnd), asc(schema.equityXbrlFact.concept));
    return rows.map((row) => ({
      issuerId: row.issuerId,
      taxonomy: row.taxonomy,
      concept: row.concept,
      value: row.value,
      unit: row.unit,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      instant: row.instant,
      fiscalYear: row.fiscalYear,
      fiscalPeriod: row.fiscalPeriod,
      form: row.form,
      frame: row.frame,
      accessionNumber: row.accessionNumber,
      filedDate: row.filedDate,
      sourcePayloadHash: row.sourcePayloadHash,
      segment: row.segment,
      qualityFlags: row.qualityFlags,
    }));
  }

  async pruneSupersededXbrlFacts(keepPayloadVersions: number, limit: number): Promise<number> {
    const keep = Math.max(1, Math.min(keepPayloadVersions, 10));
    const boundedLimit = Math.max(1, Math.min(limit, 100_000));
    const result = await db.execute<{ id: string }>(sql`
      with payload_versions as (
        select issuer_id, source_payload_hash,
               dense_rank() over (
                 partition by issuer_id
                 order by max(created_at) desc, source_payload_hash desc
               ) as payload_rank
        from equity_xbrl_facts
        group by issuer_id, source_payload_hash
      ), doomed as (
        select fact.id
        from equity_xbrl_facts fact
        join payload_versions version
          on version.issuer_id = fact.issuer_id
         and version.source_payload_hash = fact.source_payload_hash
        where version.payload_rank > ${keep}
          and not exists (
            select 1
            from equity_sync_state current_payload
            where current_payload.provider = 'sec'
              and current_payload.resource_type = 'company_facts'
              and current_payload.entity_id = fact.issuer_id::text
              and current_payload.content_hash = fact.source_payload_hash
          )
        order by fact.created_at asc, fact.id
        limit ${boundedLimit}
      )
      delete from equity_xbrl_facts fact
      using doomed
      where fact.id = doomed.id
      returning fact.id
    `);
    return result.rows.length;
  }

  async replaceFinancialObservations(
    target: IssuerSyncTarget,
    normalizerVersion: string,
    sourcePayloadHash: string,
    rows: readonly FinancialObservationUpsert[],
    diagnostics: readonly NormalizationDiagnostic[],
  ): Promise<{ observations: number; diagnostics: number; normalizedAt: string } | null> {
    const { issuerId } = target;
    return withTransaction(async (tx) => {
      await lockIssuerNormalization(tx, issuerId);
      // Jobs compute outside the transaction and may lag an SEC refresh.
      const { rows: [active] } = await tx.execute<{
        content_hash: string | null;
        sic: string | null;
        fiscal_year_end: string | null;
        filing_regime: IssuerSyncTarget["filingRegime"];
      }>(sql`
        select sync.content_hash, issuer.sic, issuer.fiscal_year_end, issuer.filing_regime
        from equity_sync_state sync
        join equity_issuers issuer on issuer.id = ${issuerId}
        where sync.provider = 'sec' and sync.resource_type = 'company_facts' and sync.entity_id = ${issuerId}
        for update of sync
      `);
      if (
        !active ||
        active.content_hash !== sourcePayloadHash ||
        active.sic !== target.sic ||
        active.fiscal_year_end !== target.fiscalYearEnd ||
        active.filing_regime !== target.filingRegime
      )
        return null;
      const { rows: [priorRun] } = await tx.execute<{
        content_hash: string | null;
        cursor: string | null;
        last_success_at: string | null;
      }>(sql`
        select content_hash, cursor, last_success_at
        from equity_sync_state
        where provider = 'derived' and resource_type = 'normalization' and entity_id = ${issuerId}
        for update
      `);
      const priorNormalizedAt = asIso(priorRun?.last_success_at);
      if (priorRun?.content_hash === sourcePayloadHash && priorRun.cursor === normalizerVersion && priorNormalizedAt) {
        const existingCounts = await tx.execute<{ observations: number; diagnostics: number }>(sql`
          select
            (select count(*)::int from equity_financial_observations
             where issuer_id = ${issuerId} and current) as observations,
            (select count(*)::int from equity_normalization_diagnostics
             where issuer_id = ${issuerId} and normalizer_version = ${normalizerVersion}
               and source_payload_hash = ${sourcePayloadHash}) as diagnostics
        `);
        return {
          observations: numberValue(existingCounts.rows[0]?.observations),
          diagnostics: numberValue(existingCounts.rows[0]?.diagnostics),
          normalizedAt: priorNormalizedAt,
        };
      }
      const normalizedAt = new Date();
      await tx
        .update(schema.equityFinancialObservation)
        .set({ current: false, supersededAt: normalizedAt })
        .where(
          and(
            eq(schema.equityFinancialObservation.issuerId, issuerId),
            eq(schema.equityFinancialObservation.current, true),
          ),
        );
      let count = 0;
      for (const chunk of chunks(rows, 500)) {
        if (chunk.length === 0) continue;
        const persisted = await tx
          .insert(schema.equityFinancialObservation)
          .values(
            chunk.map((row) => ({
              issuerId,
              metricKey: row.metricKey,
              periodStart: row.periodStart,
              periodEnd: row.periodEnd,
              fiscalYear: row.fiscalYear,
              fiscalPeriod: row.fiscalPeriod,
              periodicity: row.periodicity,
              value: row.value,
              unit: row.unit,
              currency: row.currency,
              derivation: row.derivation,
              sourceFactIds: row.sourceIds,
              accessionNumbers: row.accessionNumbers,
              qualityFlags: row.qualityFlags,
              confidence: row.confidence.toFixed(5),
              normalizerVersion,
              current: true,
              filedAt: row.filedAt,
            })),
          )
          .returning({ id: schema.equityFinancialObservation.id });
        count += persisted.length;
      }
      await tx
        .delete(schema.equityNormalizationDiagnostic)
        .where(
          and(
            eq(schema.equityNormalizationDiagnostic.issuerId, issuerId),
            eq(schema.equityNormalizationDiagnostic.normalizerVersion, normalizerVersion),
          ),
        );
      let diagnosticCount = 0;
      for (const chunk of chunks(diagnostics, 500)) {
        if (chunk.length === 0) continue;
        const persisted = await tx
          .insert(schema.equityNormalizationDiagnostic)
          .values(
            chunk.map((diagnostic) => ({
              issuerId,
              normalizerVersion,
              sourcePayloadHash,
              metricKey: diagnostic.metricKey,
              candidate: diagnostic.candidate,
              score: diagnostic.score.toFixed(5),
              selected: diagnostic.selected,
              qualityFlags: diagnostic.qualityFlags,
              rejectedReasons: diagnostic.rejectedReasons,
            })),
          )
          .returning({ id: schema.equityNormalizationDiagnostic.id });
        diagnosticCount += persisted.length;
      }
      await tx
        .update(schema.equityIssuer)
        .set({ dataVersion: sql`${schema.equityIssuer.dataVersion} + 1`, updatedAt: normalizedAt })
        .where(eq(schema.equityIssuer.id, issuerId));
      await tx
        .update(schema.equitySecurity)
        .set({ dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`, updatedAt: normalizedAt })
        .where(eq(schema.equitySecurity.issuerId, issuerId));
      await tx
        .insert(schema.equitySyncState)
        .values({
          provider: "derived",
          resourceType: "normalization",
          entityId: issuerId,
          contentHash: sourcePayloadHash,
          cursor: normalizerVersion,
          lastAttemptAt: normalizedAt,
          lastSuccessAt: normalizedAt,
          lastChangeAt: normalizedAt,
          consecutiveFailures: 0,
        })
        .onConflictDoUpdate({
          target: [
            schema.equitySyncState.provider,
            schema.equitySyncState.resourceType,
            schema.equitySyncState.entityId,
          ],
          set: {
            contentHash: sourcePayloadHash,
            cursor: normalizerVersion,
            lastAttemptAt: normalizedAt,
            lastSuccessAt: normalizedAt,
            lastChangeAt: normalizedAt,
            consecutiveFailures: 0,
            lastErrorCategory: null,
            updatedAt: normalizedAt,
          },
        });
      return { observations: count, diagnostics: diagnosticCount, normalizedAt: normalizedAt.toISOString() };
    });
  }

  async listIssuerObservations(issuerId: string): Promise<EquityFinancialObservation[]> {
    const rows = await db
      .select()
      .from(schema.equityFinancialObservation)
      .where(
        and(
          eq(schema.equityFinancialObservation.issuerId, issuerId),
          eq(schema.equityFinancialObservation.current, true),
        ),
      )
      .orderBy(desc(schema.equityFinancialObservation.periodEnd), asc(schema.equityFinancialObservation.metricKey));
    return rows.map(mapObservation);
  }

  async upsertMetricSnapshot(snapshot: MetricSnapshotUpsert): Promise<void> {
    const date = snapshot.asOf.toISOString().slice(0, 10);
    const metric = (key: EquityMetricKey) => snapshot.metrics[key] ?? null;
    const values = {
      securityId: snapshot.securityId,
      issuerId: snapshot.issuerId,
      asOf: snapshot.asOf,
      snapshotDate: date,
      referenceQuoteValue: snapshot.prices.underlyingReference.value,
      referenceQuoteCurrency: snapshot.prices.underlyingReference.currency,
      referenceQuoteSource: snapshot.prices.underlyingReference.source,
      referenceQuoteAt: snapshot.prices.underlyingReference.asOf
        ? new Date(snapshot.prices.underlyingReference.asOf)
        : null,
      tokenReferenceValue: snapshot.prices.tokenReference.value,
      tokenReferenceCurrency: snapshot.prices.tokenReference.currency,
      tokenReferenceAt: snapshot.prices.tokenReference.asOf ? new Date(snapshot.prices.tokenReference.asOf) : null,
      tokenMarketValue: snapshot.prices.tokenMarket.value,
      tokenMarketQuoteCurrency: snapshot.prices.tokenMarket.quoteCurrency,
      tokenMarketAt: snapshot.prices.tokenMarket.asOf ? new Date(snapshot.prices.tokenMarket.asOf) : null,
      tokenMarketStatus: snapshot.prices.tokenMarket.status,
      tokenMarketPairId: snapshot.prices.tokenMarket.pairId,
      tokenSpreadToReferencePct: snapshot.prices.tokenMarket.spreadToReferencePct,
      tokenLiquidityUsd: snapshot.prices.tokenMarket.liquidityUsd,
      tokenVolume24hUsd: snapshot.prices.tokenMarket.volume24hUsd,
      sharesValue: snapshot.sharesValue,
      sharesSourceId: snapshot.sharesSourceId,
      sharesAsOf: snapshot.sharesAsOf,
      fxValue: snapshot.fxValue,
      fxSourceId: snapshot.fxSourceId,
      marketCap: snapshot.marketCap,
      enterpriseValue: snapshot.enterpriseValue,
      revenueGrowthTtm: metric("revenue_growth_yoy"),
      grossMargin: metric("gross_margin"),
      operatingMargin: metric("operating_margin"),
      netMargin: metric("net_margin"),
      fcfMargin: metric("fcf_margin"),
      currentRatio: metric("current_ratio"),
      debtToEquity: metric("debt_to_equity"),
      roa: metric("roa"),
      roe: metric("roe"),
      roic: metric("roic"),
      pe: metric("pe"),
      ps: metric("ps"),
      pb: metric("pb"),
      evSales: metric("ev_sales"),
      evOperatingIncome: metric("ev_operating_income"),
      fcfYield: metric("fcf_yield"),
      earningsYield: metric("earnings_yield"),
      additionalMetrics: Object.fromEntries(
        Object.entries(snapshot.metrics).filter(([, value]) => value !== undefined),
      ),
      metricDetails: snapshot.metricDetails,
      warnings: snapshot.warnings,
      sourceRefs: snapshot.sourceRefs,
      calculatorVersion: snapshot.calculatorVersion,
    };
    await withTransaction(async (tx) => {
      await tx
        .insert(schema.equityMetricSnapshot)
        .values(values)
        .onConflictDoUpdate({
          target: [
            schema.equityMetricSnapshot.securityId,
            schema.equityMetricSnapshot.snapshotDate,
            schema.equityMetricSnapshot.calculatorVersion,
          ],
          set: { ...values, createdAt: new Date() },
        });
      await tx
        .update(schema.equitySecurity)
        .set({
          dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`,
          updatedAt: snapshot.asOf,
        })
        .where(eq(schema.equitySecurity.id, snapshot.securityId));
    });
  }

  async recomputeCoverage(issuerId: string): Promise<void> {
    const result = await db.execute<{
      security_type: EquitySecuritySummary["securityType"];
      identity_resolved: boolean;
      cik: string | null;
      filing_regime: "domestic" | "foreign_private" | "fund" | "private" | "unknown";
      filing_count: number;
      metric_count: number;
      quarter_count: number;
      sic: string | null;
    }>(sql`
      select s.security_type,
             bool_or(s.identity_status = 'resolved') as identity_resolved,
             i.cik, i.filing_regime, i.sic,
             (select count(*)::int from equity_filings f where f.issuer_id = i.id) as filing_count,
             (select count(distinct o.metric_key)::int from equity_financial_observations o where o.issuer_id = i.id and o.current) as metric_count,
             (select count(distinct o.period_end)::int
              from equity_financial_observations o
              where o.issuer_id = i.id and o.current
                and o.periodicity = 'quarter' and o.metric_key = 'revenue') as quarter_count
      from equity_issuers i
      join equity_securities s on s.issuer_id = i.id
      where i.id = ${issuerId}
      group by i.id, s.security_type, i.cik, i.filing_regime, i.sic
      order by (s.security_type = 'common_stock') desc
      limit 1
    `);
    const row = result.rows[0];
    if (!row) return;
    const specializedIssuer = Boolean(row.sic && /^60|^61|^62|^63|^64|^67/.test(row.sic));
    const coverage = computeCoverage({
      identityResolved: row.identity_resolved,
      securityType: row.security_type,
      filingRegime: row.filing_regime,
      hasCik: Boolean(row.cik),
      filingCount: numberValue(row.filing_count),
      normalizedMetricCount: numberValue(row.metric_count),
      standardizedQuarterCount: numberValue(row.quarter_count),
      specializedIssuer,
    });
    await withTransaction(async (tx) => {
      await tx
        .update(schema.equityIssuer)
        .set({
          coverageTier: coverage.tier,
          coverageReasons: coverage.reasons,
          dataVersion: sql`${schema.equityIssuer.dataVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(schema.equityIssuer.id, issuerId));
      await tx
        .update(schema.equitySecurity)
        .set({
          dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(schema.equitySecurity.issuerId, issuerId));
    });
    this.invalidateCoverageCache();
  }

  async listOutbox(limit: number): Promise<IngestionOutboxRow[]> {
    const rows = await db
      .select()
      .from(schema.equityIngestionOutbox)
      .where(
        and(
          or(eq(schema.equityIngestionOutbox.status, "pending"), eq(schema.equityIngestionOutbox.status, "failed")),
          sql`${schema.equityIngestionOutbox.availableAt} <= now()`,
        ),
      )
      .orderBy(asc(schema.equityIngestionOutbox.availableAt))
      .limit(Math.max(1, Math.min(limit, 1_000)));
    return rows.map((row) => ({
      id: row.id,
      eventType: row.eventType,
      aggregateId: row.aggregateId,
      payload: row.payload,
      attemptCount: row.attemptCount,
    }));
  }

  async markOutboxProcessed(id: string): Promise<void> {
    await db
      .update(schema.equityIngestionOutbox)
      .set({ status: "processed", processedAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.equityIngestionOutbox.id, id));
  }

  async markOutboxFailed(id: string, error: string): Promise<void> {
    await db
      .update(schema.equityIngestionOutbox)
      .set({
        status: "failed",
        attemptCount: sql`${schema.equityIngestionOutbox.attemptCount} + 1`,
        lastError: error.slice(0, 2_000),
        availableAt: sql`now() + least(interval '6 hours', interval '30 seconds' * power(2, ${schema.equityIngestionOutbox.attemptCount}))`,
        updatedAt: new Date(),
      })
      .where(eq(schema.equityIngestionOutbox.id, id));
  }

  async pruneDocumentContent(before: Date, limit: number): Promise<{ pruned: number; storageKeys: string[] }> {
    const result = await db.execute<{ id: string; storage_key: string | null }>(sql`
      with candidates as (
        select d.id, d.filing_id, d.storage_key
        from equity_filing_documents d
        join equity_filings f on f.id = d.filing_id
        where d.retrieved_at < ${before}
          and (d.sanitized_text is not null or d.compressed_text is not null or d.storage_key is not null)
          and not exists (
            select 1 from equity_notes n
            where exists (
              select 1
              from equity_document_chunks pinned_chunk
              where pinned_chunk.document_id = d.id
                and n.chunk_ids ? pinned_chunk.id::text
            )
          )
        order by d.retrieved_at asc
        limit ${Math.max(1, Math.min(limit, 10_000))}
        for update skip locked
      ), deleted_chunks as (
        delete from equity_document_chunks c using candidates x where c.document_id = x.id
      ), updated_documents as (
        update equity_filing_documents d
        set sanitized_text = null, compressed_text = null,
            extraction_status = 'unsupported',
            extraction_error = 'retention_pruned',
            updated_at = now()
        from candidates x
        where d.id = x.id
        returning d.id, d.filing_id, x.storage_key
      ), affected_issuers as (
        select distinct f.issuer_id
        from equity_filings f
        join updated_documents d on d.filing_id = f.id
      ), updated_filings as (
        update equity_filings f
        set content_state = case
              when exists (
                select 1 from equity_filing_documents remaining
                where remaining.filing_id = f.id
                  and remaining.id not in (select id from candidates)
                  and remaining.extraction_status = 'available'
                  and remaining.sanitized_text is not null
              ) then 'available'::equity_content_state
              else 'metadata_only'::equity_content_state
            end,
            updated_at = now()
        where f.id in (select distinct filing_id from updated_documents)
      ), updated_issuers as (
        update equity_issuers i
        set data_version = i.data_version + 1, updated_at = now()
        where i.id in (select issuer_id from affected_issuers)
      ), updated_securities as (
        update equity_securities s
        set data_version = s.data_version + 1, updated_at = now()
        where s.issuer_id in (select issuer_id from affected_issuers)
      )
      select id, storage_key from updated_documents
    `);
    return {
      pruned: result.rows.length,
      storageKeys: result.rows.flatMap((row) => (row.storage_key ? [row.storage_key] : [])),
    };
  }

  async clearPrunedDocumentStorageKeys(storageKeys: readonly string[]): Promise<number> {
    if (storageKeys.length === 0) return 0;
    const normalized = [...new Set(storageKeys)];
    const result = await db.execute<{ id: string }>(sql`
      update equity_filing_documents
      set storage_key = null, updated_at = now()
      where storage_key in (${sqlValueList(normalized)})
        and sanitized_text is null
        and compressed_text is null
        and extraction_status = 'unsupported'
        and extraction_error = 'retention_pruned'
      returning id
    `);
    return result.rows.length;
  }

  async reconcileWatchlistPopularity(): Promise<number> {
    return withTransaction(async (tx) => {
      const populated = await tx.execute<{ security_id: string }>(sql`
        insert into equity_popularity as popularity (security_id, watchlist_count, updated_at)
        select item.security_id, count(*)::int, now()
        from equity_watchlist_items item
        group by item.security_id
        on conflict (security_id) do update set
          watchlist_count = excluded.watchlist_count,
          updated_at = now()
        where popularity.watchlist_count is distinct from excluded.watchlist_count
        returning security_id
      `);
      const cleared = await tx.execute<{ security_id: string }>(sql`
        update equity_popularity popularity
        set watchlist_count = 0, updated_at = now()
        where popularity.watchlist_count <> 0
          and not exists (
            select 1 from equity_watchlist_items item
            where item.security_id = popularity.security_id
          )
        returning security_id
      `);
      return populated.rows.length + cleared.rows.length;
    });
  }

  async upsertFxRates(
    baseCurrency: string,
    asOfValue: string,
    rates: Readonly<Record<string, string>>,
    sourceHash: string,
  ): Promise<number> {
    const entries = Object.entries(rates);
    if (entries.length === 0) return 0;
    // One multi-row upsert instead of one round trip per currency pair.
    const persisted = await db
      .insert(schema.equityFxRate)
      .values(
        entries.map(([quoteCurrency, value]) => ({
          baseCurrency,
          quoteCurrency,
          asOf: asOfValue,
          value,
          sourceHash,
        })),
      )
      .onConflictDoUpdate({
        target: [schema.equityFxRate.baseCurrency, schema.equityFxRate.quoteCurrency, schema.equityFxRate.asOf],
        set: { value: sql`excluded.value`, sourceHash: sql`excluded.source_hash`, retrievedAt: new Date() },
      })
      .returning({ base: schema.equityFxRate.baseCurrency });
    return persisted.length;
  }

  async getFxConversion(
    fromCurrency: string,
    toCurrency: string,
    maxAgeDays: number,
  ): Promise<{
    factor: string;
    asOf: string;
    source: ResearchSourceRef;
  } | null> {
    const from = fromCurrency.toUpperCase();
    const to = toCurrency.toUpperCase();
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || from === to) return null;
    const result = await db.execute<{
      factor: string;
      as_of: string;
      retrieved_at: string;
    }>(sql`
      select (target.value / source.value)::text as factor,
        source.as_of, greatest(source.retrieved_at, target.retrieved_at) as retrieved_at
      from equity_fx_rates source
      join equity_fx_rates target
        on target.base_currency = source.base_currency and target.as_of = source.as_of
      where source.base_currency = 'EUR'
        and source.quote_currency = ${from}
        and target.quote_currency = ${to}
        and source.value > 0 and source.value < 'Infinity'::numeric
        and target.value > 0 and target.value < 'Infinity'::numeric
        and source.as_of >= current_date - ${Math.max(1, Math.min(maxAgeDays, 30))}::int
      order by source.as_of desc
      limit 1
    `);
    const row = result.rows[0];
    const asOfValue = asDate(row?.as_of);
    if (!row || !asOfValue) return null;
    return {
      factor: row.factor,
      asOf: asOfValue,
      source: {
        id: `ecb-fx:${asOfValue}:${from}:${to}`,
        provider: "ecb",
        label: `ECB reference-rate conversion ${from}/${to} at ${row.factor}`,
        url: "https://data-api.ecb.europa.eu/service/data/EXR",
        retrievedAt: asIso(row.retrieved_at) ?? `${asOfValue}T00:00:00.000Z`,
        asOf: `${asOfValue}T00:00:00.000Z`,
      },
    };
  }

  async listUniverse(query: EquityUniverseQuery): Promise<EquityUniversePage> {
    const conditions: SQL[] = [];
    const search = query.query.trim();
    const pattern = `%${escapeLikePattern(search)}%`;
    if (search) {
      conditions.push(sql`(
        s.display_name ilike ${pattern}
        or word_similarity(${search}, s.display_name) >= 0.35
        or i.legal_name ilike ${pattern}
        or word_similarity(${search}, coalesce(i.legal_name, '')) >= 0.35
        or s.primary_ticker ilike ${pattern}
        or s.isin = ${search.toUpperCase()}
        or l.token_address = ${search.toLowerCase()}
        or exists (
          select 1 from equity_token_security_links search_link
          where search_link.security_id = s.id
            and search_link.token_address = ${search.toLowerCase()}
        )
        or r.symbol ilike ${pattern}
        or exists (
          select 1 from equity_security_aliases a
          where a.security_id = s.id and (a.value ilike ${pattern} or a.normalized_value ilike ${pattern})
        )
      )`);
    }
    if (query.coverage?.length)
      conditions.push(
        sql`coalesce(i.coverage_tier, 'market_only'::equity_coverage_tier) in (${sqlValueList(query.coverage)})`,
      );
    if (query.securityTypes?.length) {
      conditions.push(sql`s.security_type in (${sqlValueList(query.securityTypes)})`);
    }
    if (query.sectors?.length) conditions.push(sql`i.sector in (${sqlValueList(query.sectors)})`);
    if (query.profitability === "profitable")
      conditions.push(
        sql`snap.additional_metrics->>'net_income'::text is not null and (snap.additional_metrics->>'net_income')::numeric > 0`,
      );
    if (query.profitability === "unprofitable")
      conditions.push(
        sql`snap.additional_metrics->>'net_income'::text is not null and (snap.additional_metrics->>'net_income')::numeric <= 0`,
      );
    if (query.profitability === "unknown") conditions.push(sql`snap.additional_metrics->>'net_income' is null`);
    if (query.growth === "growing") conditions.push(sql`snap.revenue_growth_ttm > 0`);
    if (query.growth === "contracting") conditions.push(sql`snap.revenue_growth_ttm < 0`);
    if (query.growth === "flat") conditions.push(sql`snap.revenue_growth_ttm = 0`);
    if (query.growth === "unknown") conditions.push(sql`snap.revenue_growth_ttm is null`);
    if (query.valuation === "available") conditions.push(sql`snap.market_cap is not null`);
    if (query.valuation === "unavailable") conditions.push(sql`snap.market_cap is null`);
    if (query.liquidity) conditions.push(sql`${tokenLiquidityStatusSql()} = ${query.liquidity}`);
    if (query.freshness === "fresh") conditions.push(sql`snap.as_of >= now() - interval '24 hours'`);
    if (query.freshness === "stale") conditions.push(sql`snap.as_of < now() - interval '24 hours'`);
    if (query.freshness === "unknown") conditions.push(sql`snap.as_of is null`);
    const offset = decodeOffset(query.cursor);
    const searchOrder = search
      ? sql`
          case
            when l.token_address = ${search.toLowerCase()} or exists (
              select 1 from equity_token_security_links exact_link
              where exact_link.security_id = s.id
                and exact_link.token_address = ${search.toLowerCase()}
            ) then 0
            when upper(coalesce(s.isin, '')) = ${search.toUpperCase()} then 1
            when upper(coalesce(r.symbol, '')) = ${search.toUpperCase()} then 2
            when upper(coalesce(s.primary_ticker, '')) = ${search.toUpperCase()} then 3
            when exists (
              select 1 from equity_security_aliases exact_alias
              where exact_alias.security_id = s.id
                and upper(exact_alias.value) = ${search.toUpperCase()}
            ) then 4
            when lower(s.display_name) = ${search.toLowerCase()} then 5
            when lower(coalesce(i.legal_name, '')) = ${search.toLowerCase()} then 6
            when lower(s.display_name) like ${`${escapeLikePattern(search.toLowerCase())}%`} then 7
            when lower(coalesce(i.legal_name, '')) like ${`${escapeLikePattern(search.toLowerCase())}%`} then 8
            when s.display_name ilike ${pattern} or i.legal_name ilike ${pattern} then 9
            else 10
          end asc,
          greatest(
             similarity(lower(s.display_name), ${search.toLowerCase()}),
             similarity(lower(coalesce(i.legal_name, '')), ${search.toLowerCase()}),
            coalesce((
              select max(similarity(lower(search_alias.value), ${search.toLowerCase()}))
              from equity_security_aliases search_alias
              where search_alias.security_id = s.id
            ), 0)
          ) desc,
          s.display_name asc,
          s.id asc`
      : sql`s.display_name asc, s.id asc`;
    const items = await loadUniverseRows(conditions, searchOrder, query.limit + 1, offset);
    const hasMore = items.length > query.limit;
    const pageItems = items.slice(0, query.limit);
    return {
      items: pageItems,
      nextCursor: hasMore ? encodeOffset(offset + query.limit) : null,
      coverage: await this.coverageSummary(),
    };
  }

  async getSecurity(reference: string): Promise<EquitySecuritySummary | null> {
    const normalized = reference.toLowerCase();
    const result = await db.execute<RawSecurityRow>(
      securitySql(
        sql`
      s.id::text = ${normalized}
      or s.slug = ${normalized}
      or lower(coalesce(s.isin, '')) = ${normalized}
      or lower(coalesce(l.rhj_asset_id, '')) = ${normalized}
      or l.token_address = ${normalized}
      or exists (
        select 1 from equity_token_security_links alternate_link
        where alternate_link.security_id = s.id
          and (
            alternate_link.token_address = ${normalized}
            or lower(coalesce(alternate_link.rhj_asset_id, '')) = ${normalized}
          )
      )
    `,
        sql`(s.id::text = ${normalized}) desc, (s.slug = ${normalized}) desc, s.id asc`,
        1,
        0,
      ),
    );
    const row = result.rows[0];
    return row ? mapSecurity(row) : null;
  }

  /**
   * Resolve many securities by id in one query (N+1 fix for watchlists and
   * peers): `securitySql` is the widest query in the codebase, so resolving
   * per item multiplies lateral subqueries per item.
   */
  async getSecuritiesByIds(securityIds: readonly string[]): Promise<Map<string, EquitySecuritySummary>> {
    const ids = [...new Set(securityIds.filter(Boolean))];
    if (ids.length === 0) return new Map();
    const result = await db.execute<RawSecurityRow>(
      securitySql(
        sql`lower(s.id::text) in (${sqlValueList(ids.map((id) => id.toLowerCase()))})`,
        sql`s.id asc`,
        ids.length,
        0,
      ),
    );
    const byId = new Map<string, EquitySecuritySummary>();
    for (const row of result.rows) {
      const security = mapSecurity(row);
      byId.set(security.id, security);
    }
    return byId;
  }

  async listMetrics(securityId: string): Promise<SourcedMetric[]> {
    const security = await this.getSecurity(securityId);
    if (!security) return [];
    return this.listMetricsForSecurity(security);
  }

  /**
   * Metrics for an already-resolved security — avoids re-running the heavy
   * `securitySql` query a second time (N+1 fix for peers/watchlists/compare).
   */
  async listMetricsForSecurity(security: EquitySecuritySummary): Promise<SourcedMetric[]> {
    const byId = await this.listMetricsForSecurities([security]);
    return byId.get(security.id) ?? [];
  }

  /**
   * Metrics for many already-resolved securities in ONE pass. The observation
   * CTE and the latest-snapshot lookup were both per-security queries, so N
   * securities used to issue 2N round trips (the compare fan-out). This
   * batches both into two queries and groups in-process.
   */
  async listMetricsForSecurities(
    securities: readonly EquitySecuritySummary[],
  ): Promise<Map<string, SourcedMetric[]>> {
    const result = new Map<string, SourcedMetric[]>();
    if (securities.length === 0) return result;

    const issuerIds = [...new Set(securities.map((security) => security.issuer?.id).filter(Boolean))] as string[];
    const observationRows: Array<RawMetricRow & { issuer_id: string }> =
      issuerIds.length === 0
        ? []
        : (
            await db.execute<RawMetricRow & { issuer_id: string }>(sql`
              with latest_observation as (
                select distinct on (o.metric_key, o.issuer_id)
                  o.issuer_id, o.metric_key, o.value, o.unit, o.currency, o.periodicity, o.period_end,
                  o.source_fact_ids, o.quality_flags, o.derivation
                from equity_financial_observations o
                where o.issuer_id in (${sqlValueList(issuerIds)}) and o.current
                order by o.metric_key, o.issuer_id, o.period_end desc,
                         case o.periodicity when 'ttm' then 0 when 'quarter' then 1 when 'annual' then 2 else 3 end,
                         o.confidence desc
              )
              select issuer_id, metric_key, value, unit, currency, periodicity, period_end,
                     source_fact_ids, quality_flags, derivation
              from latest_observation
              order by metric_key, issuer_id
            `)
          ).rows;

    const metricsByIssuer = new Map<string, Map<EquityMetricKey, SourcedMetric>>();
    for (const row of observationRows) {
      if (!isMetricKey(row.metric_key)) continue;
      let metrics = metricsByIssuer.get(row.issuer_id);
      if (!metrics) {
        metrics = new Map();
        metricsByIssuer.set(row.issuer_id, metrics);
      }
      metrics.set(row.metric_key, {
        key: row.metric_key,
        label: metricLabel(row.metric_key),
        value: row.value,
        unit: row.unit,
        currency: row.currency,
        periodicity: row.periodicity,
        periodEnd: asDate(row.period_end),
        sourceIds: jsonArray<string>(row.source_fact_ids),
        qualityFlags: qualityFlags(row.quality_flags),
        formula: row.derivation === "direct" ? null : row.derivation,
        unavailableReason: null,
      });
    }

    const securityIds = [...new Set(securities.map((security) => security.id))];
    const snapshotRows = await db
      .selectDistinctOn([schema.equityMetricSnapshot.securityId])
      .from(schema.equityMetricSnapshot)
      .where(inArray(schema.equityMetricSnapshot.securityId, securityIds))
      .orderBy(
        asc(schema.equityMetricSnapshot.securityId),
        desc(schema.equityMetricSnapshot.asOf),
        desc(schema.equityMetricSnapshot.createdAt),
        desc(schema.equityMetricSnapshot.id),
      );
    const snapshotBySecurityId = new Map(snapshotRows.map((row) => [row.securityId, row]));

    for (const security of securities) {
      let metrics = security.issuer ? metricsByIssuer.get(security.issuer.id) : undefined;
      const snapshot = snapshotBySecurityId.get(security.id);
      if (snapshot) {
        metrics = new Map(metrics);
        applySnapshotToMetrics(metrics, snapshot);
      }
      result.set(
        security.id,
        metrics ? [...metrics.values()].sort((left, right) => metricOrder(left.key) - metricOrder(right.key)) : [],
      );
    }
    return result;
  }

  async listFinancials(input: {
    securityId: string;
    statement: "income" | "balance" | "cash_flow" | "shares";
    periodicity: "quarter" | "annual";
    limit: number;
  }): Promise<EquityFinancials | null> {
    const security = await this.getSecurity(input.securityId);
    if (!security) return null;
    return this.listFinancialsForSecurity(security, input);
  }

  /** Financial statements for an already-resolved security — avoids re-running
   * the heavy `securitySql` query that `listFinancials` performs internally. */
  async listFinancialsForSecurity(
    security: EquitySecuritySummary,
    input: {
      statement: "income" | "balance" | "cash_flow" | "shares";
      periodicity: "quarter" | "annual";
      limit: number;
    },
  ): Promise<EquityFinancials | null> {
    if (!security.issuer) return null;
    const allowed = statementMetricKeys[input.statement];
    const periodRows = await db.execute<{ period_end: string }>(sql`
      select distinct period_end
      from equity_financial_observations
      where issuer_id = ${security.issuer.id}
        and current
        and periodicity = ${input.periodicity}::equity_periodicity
        and metric_key in (${sqlValueList(allowed)})
      order by period_end desc
      limit ${Math.max(1, Math.min(input.limit, 20))}
    `);
    const periods = periodRows.rows
      .map((row) => asDate(row.period_end))
      .filter((value): value is string => Boolean(value));
    if (periods.length === 0)
      return { security, statement: input.statement, periodicity: input.periodicity, observations: [] };
    const rows = await db
      .select()
      .from(schema.equityFinancialObservation)
      .where(
        and(
          eq(schema.equityFinancialObservation.issuerId, security.issuer.id),
          eq(schema.equityFinancialObservation.current, true),
          eq(schema.equityFinancialObservation.periodicity, input.periodicity),
          inArray(schema.equityFinancialObservation.metricKey, allowed),
          inArray(schema.equityFinancialObservation.periodEnd, periods),
        ),
      )
      .orderBy(desc(schema.equityFinancialObservation.periodEnd), asc(schema.equityFinancialObservation.metricKey));
    return {
      security,
      statement: input.statement,
      periodicity: input.periodicity,
      observations: rows.map(mapObservation),
    };
  }

  async listFilings(
    securityId: string,
    query: FilingListQuery,
  ): Promise<{ items: EquityFiling[]; nextCursor: string | null }> {
    const security = await this.getSecurity(securityId);
    if (!security?.issuer) return { items: [], nextCursor: null };
    const conditions: SQL[] = [sql`f.issuer_id = ${security.issuer.id}`];
    if (query.forms?.length) conditions.push(sql`f.base_form in (${sqlValueList(query.forms)})`);
    if (query.category) conditions.push(sql`f.category = ${query.category}`);
    if (query.year) conditions.push(sql`extract(year from f.filed_date) = ${query.year}`);
    if (query.query) {
      const pattern = `%${escapeLikePattern(query.query)}%`;
      conditions.push(
        sql`(f.form ilike ${pattern} or f.display_accession ilike ${pattern} or f.items::text ilike ${pattern})`,
      );
    }
    const offset = decodeOffset(query.cursor);
    const result = await db.execute<RawFilingRow>(sql`
      select f.*
      from equity_filings f
      where ${sql.join(conditions, sql` and `)}
      order by f.filed_date desc, f.accepted_at desc nulls last, f.accession_number desc
      limit ${query.limit + 1} offset ${offset}
    `);
    return {
      items: result.rows.slice(0, query.limit).map(mapRawFiling),
      nextCursor: result.rows.length > query.limit ? encodeOffset(offset + query.limit) : null,
    };
  }

  async getFilingMetadata(securityId: string, accession: string): Promise<EquityFiling | null> {
    const security = await this.getSecurity(securityId);
    if (!security?.issuer) return null;
    const normalized = accession.replace(/\D/g, "");
    const result = await db.execute<RawFilingRow>(sql`
      select f.* from equity_filings f
      where f.issuer_id = ${security.issuer.id}
        and (f.accession_number = ${normalized} or f.display_accession = ${accession})
      limit 1
    `);
    const filingRow = result.rows[0];
    return filingRow ? mapRawFiling(filingRow) : null;
  }

  async getFiling(
    securityId: string,
    accession: string,
  ): Promise<{ filing: EquityFiling; documents: EquityFilingDocument[] } | null> {
    const filing = await this.getFilingMetadata(securityId, accession);
    if (!filing) return null;
    const documents = await db
      .select()
      .from(schema.equityFilingDocument)
      .where(eq(schema.equityFilingDocument.filingId, filing.id))
      .orderBy(asc(schema.equityFilingDocument.sequence), asc(schema.equityFilingDocument.filename));
    const documentIds = documents.map((document) => document.id);
    const anchorRows =
      documentIds.length === 0
        ? []
        : (
            await db.execute<{
              document_id: string;
              id: string;
              ordinal: number;
              heading_path: unknown;
              character_start: number;
              character_end: number;
              total_count: number;
            }>(sql`
      with ranked as (
        select c.*,
               row_number() over (partition by c.document_id order by c.ordinal) as row_number,
               count(*) over (partition by c.document_id)::int as total_count
        from equity_document_chunks c
        where c.document_id in (${sqlUuidList(documentIds)})
      )
      select document_id, id, ordinal, heading_path, character_start, character_end, total_count
      from ranked
      where row_number <= 500
      order by document_id, ordinal
    `)
          ).rows;
    const anchorsByDocument = new Map<string, typeof anchorRows>();
    for (const anchor of anchorRows) {
      anchorsByDocument.set(anchor.document_id, [...(anchorsByDocument.get(anchor.document_id) ?? []), anchor]);
    }
    return {
      filing,
      documents: documents.map((document) => {
        const anchors = anchorsByDocument.get(document.id) ?? [];
        return {
          id: document.id,
          filingId: document.filingId,
          sequence: document.sequence,
          filename: document.filename,
          documentType: document.documentType,
          description: document.description,
          sourceUrl: document.sourceUrl,
          mimeType: document.mimeType,
          extractionStatus: document.extractionStatus,
          sanitizedContent: document.sanitizedText,
          retrievedAt: asIso(document.retrievedAt),
          anchors: anchors.map((anchor) => ({
            chunkId: anchor.id,
            ordinal: anchor.ordinal,
            headingPath: jsonArray<string>(anchor.heading_path),
            characterStart: anchor.character_start,
            characterEnd: anchor.character_end,
          })),
          anchorsTruncated: numberValue(anchors[0]?.total_count) > anchors.length,
        };
      }),
    };
  }

  async listEvents(securityId: string, limit: number): Promise<EquityEvent[]> {
    const result = await db.execute<RawEventRow>(sql`
      select e.*, coalesce(source_filing.accession_number, document_filing.accession_number) as source_accession_number
      from equity_events e
      join equity_securities s on s.id = ${securityId}
      left join equity_filings source_filing on source_filing.id = e.source_filing_id
      left join equity_filing_documents source_document on source_document.id = e.source_document_id
      left join equity_filings document_filing on document_filing.id = source_document.filing_id
      where e.security_id = s.id or (e.security_id is null and e.issuer_id = s.issuer_id)
      order by coalesce(e.occurred_at, e.announced_at, e.effective_at, e.created_at) desc, e.id
      limit ${Math.max(1, Math.min(limit, 100))}
    `);
    return result.rows.map((row) => ({
      id: row.id,
      type: isEventType(row.event_type) ? row.event_type : "corporate_action",
      occurredAt: asIso(row.occurred_at),
      announcedAt: asIso(row.announced_at),
      effectiveAt: asIso(row.effective_at),
      title: row.title,
      summary: row.summary,
      estimated: row.estimated,
      confidence: numberValue(row.confidence),
      sourceIds: [...(row.source_accession_number ? [`sec-filing:${row.source_accession_number}`] : [])],
    }));
  }

  async listPeers(securityId: string, limit: number): Promise<EquityPeer[]> {
    const security = await this.getSecurity(securityId);
    if (!security?.issuer) return [];
    const automaticPeersAllowed =
      ["common_stock", "adr", "unit"].includes(security.securityType) &&
      !["fund", "private"].includes(security.issuer.filingRegime) &&
      !["market_only", "unsupported", "fund"].includes(security.coverageTier);
    const result = await db.execute<{ id: string; reason: EquityPeer["reason"]; score: number }>(sql`
      with target_size as (
        select m.market_cap,
               nullif(m.metric_details->'revenue'->>'value', '')::numeric as revenue
        from equity_metric_snapshots m
        where m.security_id = ${securityId}
        order by m.as_of desc, m.created_at desc, m.id desc
        limit 1
      ), curated as (
        select candidate.id, 'curated'::text as reason,
               (2.0 + greatest(-0.25, least(0.25, o.priority::float8 / 1000.0)))::float8 as score,
               o.priority,
               0::float8 as size_distance
        from equity_peer_overrides o
        join equity_securities candidate
          on candidate.issuer_id = o.peer_issuer_id
         and (o.peer_security_id is null or candidate.id = o.peer_security_id)
        where o.active
          and o.target_issuer_id = ${security.issuer.id}
          and (o.target_security_id is null or o.target_security_id = ${securityId})
          and candidate.id <> ${securityId}
          and candidate.identity_status = 'resolved'
          and exists (
            select 1
            from equity_token_security_links active_peer_link
            join chain_token_registry active_peer_token
              on active_peer_token.chain_id = active_peer_link.chain_id
             and lower(active_peer_token.address) = active_peer_link.token_address
            where active_peer_link.security_id = candidate.id
              and active_peer_token.source_type = 'rhj'
              and active_peer_token.asset_status = 'active'
          )
      ), automatic_candidates as (
        select candidate.id,
               case
                 when issuer.sic = ${security.issuer.sic} and issuer.sic is not null then 'same_sic'
                 when issuer.sector = ${security.issuer.sector} and issuer.sector is not null then 'same_sector'
                 else 'size_similarity'
               end::text as reason,
               case
                 when issuer.sic = ${security.issuer.sic} and issuer.sic is not null then 1.0
                 when issuer.sector = ${security.issuer.sector} and issuer.sector is not null then 0.7
                 else 0.3
               end::float8 as base_score,
               candidate_size.market_cap,
               candidate_size.revenue,
               target_size.market_cap as target_market_cap,
               target_size.revenue as target_revenue
        from equity_securities candidate
        join equity_issuers issuer on issuer.id = candidate.issuer_id
        left join lateral (
          select m.market_cap,
                 nullif(m.metric_details->'revenue'->>'value', '')::numeric as revenue
          from equity_metric_snapshots m
          where m.security_id = candidate.id
          order by m.as_of desc, m.created_at desc, m.id desc
          limit 1
        ) candidate_size on true
        left join target_size on true
        where ${automaticPeersAllowed}
          and candidate.id <> ${securityId}
          and candidate.identity_status = 'resolved'
          and exists (
            select 1
            from equity_token_security_links active_peer_link
            join chain_token_registry active_peer_token
              on active_peer_token.chain_id = active_peer_link.chain_id
             and lower(active_peer_token.address) = active_peer_link.token_address
            where active_peer_link.security_id = candidate.id
              and active_peer_token.source_type = 'rhj'
              and active_peer_token.asset_status = 'active'
          )
          and candidate.security_type in ('common_stock', 'adr', 'unit')
          and issuer.filing_regime not in ('fund', 'private')
          and issuer.coverage_tier not in ('market_only', 'unsupported', 'fund')
          and (
            (issuer.sic = ${security.issuer.sic} and issuer.sic is not null)
            or (issuer.sector = ${security.issuer.sector} and issuer.sector is not null)
            or (
              ${!security.issuer.sic && !security.issuer.sector}
              and candidate_size.market_cap > 0 and target_size.market_cap > 0
            )
          )
      ), automatic as (
        select id, reason,
               (base_score + case when size_distance is null then 0 else 0.2 / (1 + size_distance) end)::float8 as score,
               0 as priority,
               size_distance
        from (
          select automatic_candidates.*,
                 (
                   coalesce(abs(ln(case when market_cap > 0 then market_cap end) - ln(case when target_market_cap > 0 then target_market_cap end)), 0)
                   + coalesce(abs(ln(case when revenue > 0 then revenue end) - ln(case when target_revenue > 0 then target_revenue end)), 0)
                 ) / nullif(
                   (case when market_cap > 0 and target_market_cap > 0 then 1 else 0 end)
                   + (case when revenue > 0 and target_revenue > 0 then 1 else 0 end),
                   0
                 )::float8 as size_distance
          from automatic_candidates
        ) ranked_sizes
      ), combined as (
        select * from curated
        union all
        select * from automatic
      ), deduplicated as (
        select *, row_number() over (
          partition by id
          order by (reason = 'curated') desc, priority desc, score desc, size_distance asc nulls last
        ) as row_number
        from combined
      )
      select id, reason, score
      from deduplicated
      where row_number = 1
      order by (reason = 'curated') desc, priority desc, score desc, size_distance asc nulls last, id
      limit ${Math.max(1, Math.min(limit, 25))}
    `);
    const candidatesById = await this.getSecuritiesByIds(result.rows.map((row) => row.id));
    const peers: EquityPeer[] = [];
    for (const row of result.rows) {
      const candidate = candidatesById.get(row.id);
      if (!candidate) continue;
      peers.push({
        security: candidate,
        reason: row.reason,
        score: numberValue(row.score),
        metrics: [],
      });
    }
    const metricsBySecurity = await this.listMetricsForSecurities(peers.map((peer) => peer.security));
    for (const peer of peers) {
      peer.metrics = metricsBySecurity.get(peer.security.id) ?? [];
    }
    return peers;
  }

  async listSources(securityId: string): Promise<ResearchSourceRef[]> {
    const identity = await db.execute<{
      link_id: string;
      rhj_asset_id: string | null;
      token_symbol: string;
      resolution_method: string | null;
      status: string;
      evidence: unknown;
      updated_at: string;
    }>(sql`
      select l.id as link_id, l.rhj_asset_id,
             coalesce(r.symbol, s.primary_ticker, s.display_name) as token_symbol,
             l.resolution_method, l.status, l.evidence, l.updated_at
      from equity_token_security_links l
      join equity_securities s on s.id = l.security_id
      left join lateral (
        select token.symbol from chain_token_registry token
        where token.chain_id = l.chain_id and lower(token.address) = l.token_address
        order by ((token.source_type = 'rhj' and token.asset_status = 'active') is true) desc,
                 token.last_refreshed_at desc nulls last, token.id
        limit 1
      ) r on true
      where s.id = ${securityId}
      order by exists (
        select 1
        from chain_token_registry active_token
        where active_token.chain_id = l.chain_id
          and lower(active_token.address) = l.token_address
          and active_token.source_type = 'rhj'
          and active_token.asset_status = 'active'
      ) desc, l.locked desc, l.confidence desc nulls last, l.created_at, l.id
      limit 1
    `);
    const identitySources: ResearchSourceRef[] = [];
    const identityRow = identity.rows[0];
    if (identityRow) {
      const retrievedAt = asIso(identityRow.updated_at) ?? new Date(0).toISOString();
      const rhjSourceId = `rhj-asset:${identityRow.rhj_asset_id ?? identityRow.link_id}`;
      identitySources.push({
        id: rhjSourceId,
        provider: "rhj",
        label: `Robinhood Stock Token registry identity for ${identityRow.token_symbol}`,
        url: "https://api.robinhood.com/rhj/assets",
        retrievedAt,
      });
      const evidence = jsonRecord<Record<string, unknown>>(identityRow.evidence);
      const evidenceProvider = typeof evidence["provider"] === "string" ? evidence["provider"] : null;
      const provider =
        identityRow.resolution_method === "openfigi" || evidenceProvider === "openfigi"
          ? "openfigi"
          : identityRow.resolution_method === "sec_ticker" || evidenceProvider === "sec"
            ? "sec"
            : identityRow.resolution_method === "curated_override" || evidenceProvider === "manual"
              ? "manual"
              : "derived";
      identitySources.push({
        id: `identity-resolution:${identityRow.link_id}`,
        provider,
        label: `${identityRow.status} security identity (${identityRow.resolution_method ?? "unresolved"})`,
        ...(provider === "openfigi"
          ? { url: "https://www.openfigi.com/" }
          : provider === "sec"
            ? { url: "https://www.sec.gov/files/company_tickers_exchange.json" }
            : {}),
        retrievedAt,
        derivedFrom: [rhjSourceId],
      });
    }
    const result = await db.execute<{
      accession_number: string;
      form: string;
      source_url: string;
      source_retrieved_at: string;
      filed_date: string;
    }>(sql`
      select f.accession_number, f.form, f.source_url, f.source_retrieved_at, f.filed_date
      from equity_filings f
      join equity_securities s on s.issuer_id = f.issuer_id
      where s.id = ${securityId}
      order by exists (
        select 1
        from equity_filing_documents indexed_document
        join equity_document_chunks indexed_chunk on indexed_chunk.document_id = indexed_document.id
        where indexed_document.filing_id = f.id
      ) desc, f.filed_date desc, f.accepted_at desc nulls last, f.accession_number desc
      limit 100
    `);
    const secSources: ResearchSourceRef[] = result.rows.map((row) => ({
      id: `sec-filing:${row.accession_number}`,
      provider: "sec",
      label: `SEC ${row.form} filing ${row.accession_number}`,
      url: row.source_url,
      retrievedAt: asIso(row.source_retrieved_at) ?? new Date(0).toISOString(),
      asOf: `${asDate(row.filed_date) ?? "1970-01-01"}T00:00:00.000Z`,
      accessionNumber: row.accession_number,
    }));
    const companyFacts = await db.execute<{
      source_payload_hash: string;
      cik: string;
      retrieved_at: string;
    }>(sql`
      select f.source_payload_hash, i.cik, min(f.created_at) as retrieved_at
      from equity_xbrl_facts f
      join equity_issuers i on i.id = f.issuer_id
      join equity_securities s on s.issuer_id = i.id
      where s.id = ${securityId} and i.cik is not null
      group by f.source_payload_hash, i.cik
      order by min(f.created_at) desc, f.source_payload_hash
      limit 20
    `);
    const companyFactsSources: ResearchSourceRef[] = companyFacts.rows.map((row) => ({
      id: `sec-companyfacts:${row.source_payload_hash.slice(0, 16)}`,
      provider: "sec",
      label: `SEC Company Facts for CIK ${row.cik}`,
      url: `https://data.sec.gov/api/xbrl/companyfacts/CIK${row.cik}.json`,
      retrievedAt: asIso(row.retrieved_at) ?? new Date(0).toISOString(),
    }));
    const snapshots = await db
      .select({ sourceRefs: schema.equityMetricSnapshot.sourceRefs })
      .from(schema.equityMetricSnapshot)
      .where(eq(schema.equityMetricSnapshot.securityId, securityId))
      .orderBy(
        desc(schema.equityMetricSnapshot.asOf),
        desc(schema.equityMetricSnapshot.createdAt),
        desc(schema.equityMetricSnapshot.id),
      )
      .limit(1);
    const snapshotSources = jsonArray<ResearchSourceRef>(snapshots[0]?.sourceRefs);
    return [
      ...new Map(
        [...identitySources, ...snapshotSources, ...secSources, ...companyFactsSources].map((source) => [
          source.id,
          source,
        ]),
      ).values(),
    ];
  }

  async listSourcesForSecurities(securityIds: string[]): Promise<ResearchSourceRef[]> {
    const boundedIds = [...new Set(securityIds)].slice(0, 100);
    if (boundedIds.length === 0) return [];
    const snapshots = await db.execute<{ source_refs: unknown }>(sql`
      select distinct on (snapshot.security_id) snapshot.source_refs
      from equity_metric_snapshots snapshot
      where snapshot.security_id in (${sqlUuidList(boundedIds)})
      order by snapshot.security_id, snapshot.as_of desc, snapshot.created_at desc, snapshot.id desc
    `);
    const filingSources = await db.execute<{
      accession_number: string;
      form: string;
      source_url: string;
      source_retrieved_at: string;
      filed_date: string;
    }>(sql`
      select distinct on (security.id)
        filing.accession_number, filing.form, filing.source_url,
        filing.source_retrieved_at, filing.filed_date
      from equity_securities security
      join equity_filings filing on filing.issuer_id = security.issuer_id
      where security.id in (${sqlUuidList(boundedIds)})
      order by security.id, filing.filed_date desc, filing.accepted_at desc nulls last, filing.accession_number desc
    `);
    const sources = [
      ...snapshots.rows.flatMap((row) => jsonArray<ResearchSourceRef>(row.source_refs)),
      ...filingSources.rows.map((row): ResearchSourceRef => ({
        id: `sec-filing:${row.accession_number}`,
        provider: "sec",
        label: `SEC ${row.form} filing ${row.accession_number}`,
        url: row.source_url,
        retrievedAt: asIso(row.source_retrieved_at) ?? new Date(0).toISOString(),
        asOf: `${asDate(row.filed_date) ?? "1970-01-01"}T00:00:00.000Z`,
        accessionNumber: row.accession_number,
      })),
    ];
    return [...new Map(sources.map((source) => [source.id, source])).values()];
  }

  async screen(screen: EquityScreen): Promise<EquityUniversePage> {
    const conditions: SQL[] = [];
    const filters = screen.filters;
    if (filters.coverage?.length)
      conditions.push(
        sql`coalesce(i.coverage_tier, 'market_only'::equity_coverage_tier) in (${sqlValueList(filters.coverage)})`,
      );
    if (filters.securityTypes?.length)
      conditions.push(sql`s.security_type in (${sqlValueList(filters.securityTypes)})`);
    if (filters.sectors?.length) conditions.push(sql`i.sector in (${sqlValueList(filters.sectors)})`);
    addNumericFilter(conditions, sql`snap.market_cap`, filters.marketCapMin, ">=", filters.includeUnknown);
    addNumericFilter(conditions, sql`snap.market_cap`, filters.marketCapMax, "<=", filters.includeUnknown);
    addNumericFilter(
      conditions,
      sql`snap.revenue_growth_ttm`,
      filters.revenueGrowthTtmMin,
      ">=",
      filters.includeUnknown,
    );
    addNumericFilter(conditions, sql`snap.operating_margin`, filters.operatingMarginMin, ">=", filters.includeUnknown);
    addNumericFilter(conditions, sql`snap.fcf_yield`, filters.fcfYieldMin, ">=", filters.includeUnknown);
    addNumericFilter(conditions, sql`snap.debt_to_equity`, filters.debtToEquityMax, "<=", filters.includeUnknown);
    addNumericFilter(
      conditions,
      sql`snap.token_liquidity_usd`,
      filters.tokenLiquidityUsdMin,
      ">=",
      filters.includeUnknown,
    );
    if (filters.maxDataAgeHours !== undefined) {
      const age = sql`snap.as_of >= now() - (${filters.maxDataAgeHours} * interval '1 hour')`;
      conditions.push(filters.includeUnknown ? sql`(${age} or snap.as_of is null)` : age);
    }
    const sortExpression = screenSortExpression(screen.sort.field);
    const direction = screen.sort.direction === "asc" ? sql`asc nulls last` : sql`desc nulls last`;
    const offset = decodeOffset(screen.cursor);
    const items = await loadUniverseRows(
      conditions,
      sql`${sortExpression} ${direction}, s.id asc`,
      screen.limit + 1,
      offset,
    );
    const hasMore = items.length > screen.limit;
    return {
      items: items.slice(0, screen.limit),
      nextCursor: hasMore ? encodeOffset(offset + screen.limit) : null,
      coverage: await this.coverageSummary(),
    };
  }

  async compare(input: EquityCompareInput): Promise<EquityComparison> {
    // Both fan-outs below were per-security queries (2N round trips for N
    // securities, each repeating the heaviest query in the codebase). The
    // batched paths resolve all securities in one query and all metrics in
    // two more, regardless of comparison size.
    const byId = await this.getSecuritiesByIds(input.securityIds);
    const missingSecurityIds = input.securityIds.filter((securityId) => !byId.has(securityId.toLowerCase()));
    if (missingSecurityIds.length > 0) {
      throw new EquityResearchError("security_not_found", "One or more comparison securities were not found", {
        missingSecurityIds,
      });
    }
    const securities = input.securityIds.map(
      (securityId) => byId.get(securityId.toLowerCase()) as EquitySecuritySummary,
    );
    const metricsBySecurity = await this.listMetricsForSecurities(securities);
    const metricSets = securities.map((security) => metricsBySecurity.get(security.id) ?? []);
    const keys = [...new Set(metricSets.flatMap((metrics) => metrics.map((metric) => metric.key)))];
    return {
      securities,
      rows: keys.map((key) => ({
        metric: key,
        label: metricLabel(key),
        values: metricSets.map((metrics) => metrics.find((metric) => metric.key === key) ?? null),
        applicability: securities.map((security) =>
          equityMetricApplicable(
            issuerApplicability({
              sic: security.issuer?.sic ?? null,
              filingRegime: security.issuer?.filingRegime ?? "unknown",
              securityType: security.securityType,
            }),
            key,
          ),
        ),
      })),
    };
  }

  async touchPopularity(securityId: string, userId: string | null): Promise<void> {
    await withTransaction(async (tx) => {
      let newViewer = false;
      if (userId) {
        const inserted = await tx
          .insert(schema.equityPopularityViewer)
          .values({ securityId, userId, lastViewedAt: new Date() })
          .onConflictDoUpdate({
            target: [schema.equityPopularityViewer.securityId, schema.equityPopularityViewer.userId],
            set: { lastViewedAt: new Date() },
          })
          .returning({ created: sql<boolean>`xmax = 0` });
        newViewer = inserted[0]?.created ?? false;
      }
      await tx
        .insert(schema.equityPopularity)
        .values({
          securityId,
          viewCount: 1,
          uniqueViewerCount: newViewer ? 1 : 0,
          lastViewedAt: new Date(),
          hotUntil: new Date(Date.now() + 86_400_000),
        })
        .onConflictDoUpdate({
          target: schema.equityPopularity.securityId,
          set: {
            viewCount: sql`${schema.equityPopularity.viewCount} + 1`,
            uniqueViewerCount: newViewer
              ? sql`${schema.equityPopularity.uniqueViewerCount} + 1`
              : schema.equityPopularity.uniqueViewerCount,
            lastViewedAt: new Date(),
            hotUntil: new Date(Date.now() + 86_400_000),
            updatedAt: new Date(),
          },
        });
    });
  }

  async searchFilingChunks(input: {
    securityId: string;
    query?: string;
    chunkId?: string;
    filingId?: string;
    limit: number;
  }): Promise<Array<{ chunkId: string; headingPath: string[]; excerpt: string; sourceId: string }>> {
    const filingFilter = input.filingId ? sql`and f.id = ${input.filingId}` : sql``;
    if (input.chunkId) {
      const direct = await db.execute<{
        id: string;
        heading_path: unknown;
        excerpt: string;
        accession_number: string;
      }>(sql`
        select c.id, c.heading_path, left(c.normalized_text, 5000) as excerpt, f.accession_number
        from equity_document_chunks c
        join equity_filing_documents d on d.id = c.document_id
        join equity_filings f on f.id = d.filing_id
        join equity_securities s on s.issuer_id = f.issuer_id
        where s.id = ${input.securityId}
          and c.id = ${input.chunkId}
          ${filingFilter}
        limit 1
      `);
      return direct.rows.map((row) => ({
        chunkId: row.id,
        headingPath: jsonArray<string>(row.heading_path),
        excerpt: row.excerpt,
        sourceId: `sec-filing:${row.accession_number}`,
      }));
    }
    if (!input.query) return [];
    const result = await db.execute<{
      id: string;
      heading_path: unknown;
      excerpt: string;
      accession_number: string;
    }>(sql`
      select c.id, c.heading_path,
             regexp_replace(
               ts_headline('english', c.normalized_text, websearch_to_tsquery('english', ${input.query}),
                           'MaxFragments=2, MinWords=8, MaxWords=45'),
               '</?b>', '', 'gi'
             ) as excerpt,
             f.accession_number
      from equity_document_chunks c
      join equity_filing_documents d on d.id = c.document_id
      join equity_filings f on f.id = d.filing_id
      join equity_securities s on s.issuer_id = f.issuer_id
      where s.id = ${input.securityId}
        ${filingFilter}
        and to_tsvector('english', c.normalized_text) @@ websearch_to_tsquery('english', ${input.query})
      order by (
                 ts_rank_cd(to_tsvector('english', c.normalized_text), websearch_to_tsquery('english', ${input.query}))
                 + 0.5 * ts_rank_cd(to_tsvector('english', c.heading_path::text), websearch_to_tsquery('english', ${input.query}))
                 + case when f.base_form in ('10-K', '10-Q', '20-F', '40-F') then 0.05 else 0 end
               ) desc,
               f.filed_date desc, c.ordinal, c.id
      limit ${Math.max(1, Math.min(input.limit, 50))}
    `);
    return result.rows.map((row) => ({
      chunkId: row.id,
      headingPath: jsonArray<string>(row.heading_path),
      excerpt: row.excerpt,
      sourceId: `sec-filing:${row.accession_number}`,
    }));
  }

  async listWatchlists(
    userId: string,
  ): Promise<Array<{ id: string; name: string; itemCount: number; updatedAt: string }>> {
    const result = await db.execute<{ id: string; name: string; item_count: number; updated_at: string }>(sql`
      select w.id, w.name, count(i.security_id)::int as item_count, w.updated_at
      from equity_watchlists w
      left join equity_watchlist_items i on i.watchlist_id = w.id
      where w.user_id = ${userId}
      group by w.id
      order by w.updated_at desc, w.name
    `);
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      itemCount: numberValue(row.item_count),
      updatedAt: asIso(row.updated_at) ?? new Date(0).toISOString(),
    }));
  }

  async getWatchlist(
    userId: string,
    id: string,
  ): Promise<{
    id: string;
    name: string;
    items: EquitySecuritySummary[];
    updatedAt: string;
  } | null> {
    const [watchlist] = await db
      .select()
      .from(schema.equityWatchlist)
      .where(and(eq(schema.equityWatchlist.userId, userId), eq(schema.equityWatchlist.id, id)))
      .limit(1);
    if (!watchlist) return null;
    const itemRows = await db
      .select({ securityId: schema.equityWatchlistItem.securityId })
      .from(schema.equityWatchlistItem)
      .where(eq(schema.equityWatchlistItem.watchlistId, id))
      .orderBy(asc(schema.equityWatchlistItem.sortOrder), asc(schema.equityWatchlistItem.createdAt));
    const byId = await this.getSecuritiesByIds(itemRows.map((row) => row.securityId));
    const items = itemRows.flatMap((row) => {
      const security = byId.get(row.securityId);
      return security ? [security] : [];
    });
    return { id, name: watchlist.name, items, updatedAt: watchlist.updatedAt.toISOString() };
  }

  async createWatchlist(userId: string, name: string): Promise<{ id: string; name: string }> {
    const [row] = await db.insert(schema.equityWatchlist).values({ userId, name }).returning();
    if (!row) throw new Error("Unable to create equity watchlist");
    return { id: row.id, name: row.name };
  }

  async renameWatchlist(userId: string, id: string, name: string): Promise<boolean> {
    const rows = await db
      .update(schema.equityWatchlist)
      .set({ name, updatedAt: new Date() })
      .where(and(eq(schema.equityWatchlist.userId, userId), eq(schema.equityWatchlist.id, id)))
      .returning({ id: schema.equityWatchlist.id });
    return rows.length > 0;
  }

  async deleteWatchlist(userId: string, id: string): Promise<boolean> {
    return withTransaction(async (tx) => {
      const owned = await tx.execute<{ id: string }>(sql`
        select id from equity_watchlists
        where id = ${id} and user_id = ${userId}
        for update
      `);
      if (!owned.rows[0]) return false;
      await tx.execute(sql`
        update equity_popularity popularity
        set watchlist_count = greatest(0, popularity.watchlist_count - removed.item_count),
            updated_at = now()
        from (
          select security_id, count(*)::int as item_count
          from equity_watchlist_items
          where watchlist_id = ${id}
          group by security_id
        ) removed
        where popularity.security_id = removed.security_id
      `);
      await tx.delete(schema.equityWatchlist).where(eq(schema.equityWatchlist.id, id));
      return true;
    });
  }

  async setWatchlistItem(userId: string, watchlistId: string, securityId: string, present: boolean): Promise<boolean> {
    return withTransaction(async (tx) => {
      const owned = await tx.execute<{ id: string }>(sql`
        select id from equity_watchlists
        where id = ${watchlistId} and user_id = ${userId}
        for update
      `);
      if (!owned.rows[0]) return false;
      const security = await tx.execute<{ id: string }>(sql`
        select id from equity_securities where id = ${securityId} limit 1
      `);
      if (!security.rows[0]) {
        throw new EquityResearchError("security_not_found", "The watchlist security was not found");
      }
      if (present) {
        const orderResult = await tx.execute<{ next_order: number }>(sql`
          select coalesce(max(sort_order), -1)::int + 1 as next_order
          from equity_watchlist_items where watchlist_id = ${watchlistId}
        `);
        const inserted = await tx
          .insert(schema.equityWatchlistItem)
          .values({ watchlistId, securityId, sortOrder: numberValue(orderResult.rows[0]?.next_order) })
          .onConflictDoNothing()
          .returning({ securityId: schema.equityWatchlistItem.securityId });
        if (inserted[0]) {
          await tx
            .insert(schema.equityPopularity)
            .values({ securityId, watchlistCount: 1 })
            .onConflictDoUpdate({
              target: schema.equityPopularity.securityId,
              set: {
                watchlistCount: sql`${schema.equityPopularity.watchlistCount} + 1`,
                updatedAt: new Date(),
              },
            });
        }
      } else {
        const removed = await tx
          .delete(schema.equityWatchlistItem)
          .where(
            and(
              eq(schema.equityWatchlistItem.watchlistId, watchlistId),
              eq(schema.equityWatchlistItem.securityId, securityId),
            ),
          )
          .returning({ securityId: schema.equityWatchlistItem.securityId });
        if (removed[0]) {
          await tx
            .update(schema.equityPopularity)
            .set({
              watchlistCount: sql`greatest(0, ${schema.equityPopularity.watchlistCount} - 1)`,
              updatedAt: new Date(),
            })
            .where(eq(schema.equityPopularity.securityId, securityId));
        }
      }
      await tx
        .update(schema.equityWatchlist)
        .set({ updatedAt: new Date() })
        .where(eq(schema.equityWatchlist.id, watchlistId));
      return true;
    });
  }

  async listSavedScreens(
    userId: string,
  ): Promise<Array<{ id: string; name: string; screen: EquityScreen; updatedAt: string }>> {
    const rows = await db
      .select()
      .from(schema.equitySavedScreen)
      .where(eq(schema.equitySavedScreen.userId, userId))
      .orderBy(desc(schema.equitySavedScreen.updatedAt));
    return rows.flatMap((row) => {
      const parsed = equityScreenSchema.safeParse(row.screen);
      return parsed.success
        ? [{ id: row.id, name: row.name, screen: parsed.data, updatedAt: row.updatedAt.toISOString() }]
        : [];
    });
  }

  async saveScreen(
    userId: string,
    input: { id?: string; name: string; screen: EquityScreen },
  ): Promise<{ id: string }> {
    if (input.id) {
      const [row] = await db
        .update(schema.equitySavedScreen)
        .set({ name: input.name, screen: input.screen, updatedAt: new Date() })
        .where(and(eq(schema.equitySavedScreen.id, input.id), eq(schema.equitySavedScreen.userId, userId)))
        .returning({ id: schema.equitySavedScreen.id });
      if (!row) throw new Error("Equity saved screen not found");
      return row;
    }
    const [row] = await db
      .insert(schema.equitySavedScreen)
      .values({ userId, name: input.name, screen: input.screen })
      .returning({ id: schema.equitySavedScreen.id });
    if (!row) throw new Error("Unable to save equity screen");
    return row;
  }

  async deleteSavedScreen(userId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(schema.equitySavedScreen)
      .where(and(eq(schema.equitySavedScreen.id, id), eq(schema.equitySavedScreen.userId, userId)))
      .returning({ id: schema.equitySavedScreen.id });
    return rows.length > 0;
  }

  async listNotes(
    userId: string,
    securityId: string,
  ): Promise<
    Array<{
      id: string;
      title: string;
      body: string;
      sourceIds: string[];
      chunkIds: string[];
      updatedAt: string;
    }>
  > {
    const rows = await db
      .select()
      .from(schema.equityNote)
      .where(and(eq(schema.equityNote.userId, userId), eq(schema.equityNote.securityId, securityId)))
      .orderBy(desc(schema.equityNote.updatedAt));
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      sourceIds: row.sourceIds,
      chunkIds: row.chunkIds,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async saveNote(
    userId: string,
    input: {
      id?: string;
      securityId: string;
      title: string;
      body: string;
      sourceIds: string[];
      chunkIds: string[];
    },
  ): Promise<{ id: string }> {
    const security = await this.getSecurity(input.securityId);
    if (!security) throw new EquityResearchError("security_not_found", "The note security was not found");
    const sourceIds = [...new Set(input.sourceIds)];
    const chunkIds = [...new Set(input.chunkIds)];
    const allowedSources = new Set((await this.listSources(input.securityId)).map((source) => source.id));
    let validChunkIds = new Set<string>();
    if (chunkIds.length > 0) {
      const chunks = await db.execute<{ id: string; accession_number: string }>(sql`
        select c.id, f.accession_number
        from equity_document_chunks c
        join equity_filing_documents d on d.id = c.document_id
        join equity_filings f on f.id = d.filing_id
        join equity_securities s on s.issuer_id = f.issuer_id
        where s.id = ${input.securityId} and c.id in (${sqlUuidList(chunkIds)})
      `);
      validChunkIds = new Set(chunks.rows.map((row) => row.id));
      for (const chunk of chunks.rows) allowedSources.add(`sec-filing:${chunk.accession_number}`);
    }
    const invalidSourceIds = sourceIds.filter((sourceId) => !allowedSources.has(sourceId));
    const invalidChunkIds = chunkIds.filter((chunkId) => !validChunkIds.has(chunkId));
    if (invalidSourceIds.length > 0 || invalidChunkIds.length > 0) {
      throw new EquityResearchError("invalid_citation", "A note citation does not belong to the selected security", {
        invalidSourceIds,
        invalidChunkIds,
      });
    }
    const noteValues = {
      securityId: input.securityId,
      title: sanitizeResearchNote(input.title),
      body: sanitizeResearchNote(input.body),
      sourceIds,
      chunkIds,
    };
    if (!noteValues.title) throw new EquityResearchError("invalid_note", "A note title must contain displayable text");
    if (input.id) {
      const [row] = await db
        .update(schema.equityNote)
        .set({
          ...noteValues,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.equityNote.id, input.id), eq(schema.equityNote.userId, userId)))
        .returning({ id: schema.equityNote.id });
      if (!row) throw new Error("Equity note not found");
      return row;
    }
    const [row] = await db
      .insert(schema.equityNote)
      .values({ userId, ...noteValues })
      .returning({ id: schema.equityNote.id });
    if (!row) throw new Error("Unable to save equity note");
    return row;
  }

  async deleteNote(userId: string, id: string): Promise<boolean> {
    const rows = await db
      .delete(schema.equityNote)
      .where(and(eq(schema.equityNote.id, id), eq(schema.equityNote.userId, userId)))
      .returning({ id: schema.equityNote.id });
    return rows.length > 0;
  }

  async findBrief(
    userId: string,
    securityId: string,
    inputDataHash: string,
    promptVersion: string,
  ): Promise<StoredEquityBrief | null> {
    const rows = await db
      .select()
      .from(schema.equityResearchBrief)
      .where(
        and(
          eq(schema.equityResearchBrief.userId, userId),
          eq(schema.equityResearchBrief.securityId, securityId),
          eq(schema.equityResearchBrief.inputDataHash, inputDataHash),
          eq(schema.equityResearchBrief.promptVersion, promptVersion),
        ),
      )
      .orderBy(desc(schema.equityResearchBrief.createdAt))
      .limit(1);
    return rows[0] ? { brief: mapBrief(rows[0]), generationId: rows[0].generationId } : null;
  }

  async createBrief(input: {
    userId: string;
    securityId: string;
    inputDataHash: string;
    promptVersion: string;
    kind: "deterministic" | "generated";
    dataCutoff: Date;
    modelProvider: string | null;
    modelAlias: string | null;
    modelId: string | null;
    inputBundle: EquityBriefInput | null;
    sections: EquityBrief["sections"];
    status: EquityBrief["status"];
  }): Promise<StoredEquityBrief> {
    const [row] = await db
      .insert(schema.equityResearchBrief)
      .values(input)
      .onConflictDoNothing({
        target: [
          schema.equityResearchBrief.userId,
          schema.equityResearchBrief.securityId,
          schema.equityResearchBrief.inputDataHash,
          schema.equityResearchBrief.promptVersion,
        ],
      })
      .returning();
    if (row) return { brief: mapBrief(row), generationId: row.generationId };
    const existing = await this.findBrief(input.userId, input.securityId, input.inputDataHash, input.promptVersion);
    if (!existing) throw new Error("Equity research brief disappeared after a conflicting insert");
    return existing;
  }

  async restartBriefGeneration(userId: string, briefId: string, generationId: string): Promise<StoredEquityBrief | null> {
    const brief = schema.equityResearchBrief;
    const [row] = await db
      .update(brief)
      .set({ status: "queued", generationId: sql`uuidv7()`, sections: [], failureCode: null, updatedAt: new Date() })
      .where(and(
        eq(brief.id, briefId),
        eq(brief.userId, userId),
        eq(brief.generationId, generationId),
        eq(brief.kind, "generated"),
        eq(brief.status, "failed"),
      ))
      .returning();
    return row ? { brief: mapBrief(row), generationId: row.generationId } : null;
  }

  async getBrief(userId: string, briefId: string): Promise<EquityBrief | null> {
    const [row] = await db
      .select()
      .from(schema.equityResearchBrief)
      .where(and(eq(schema.equityResearchBrief.id, briefId), eq(schema.equityResearchBrief.userId, userId)))
      .limit(1);
    return row ? mapBrief(row) : null;
  }

  async claimBriefGeneration(briefId: string, generationId: string): Promise<{
    brief: EquityBrief;
    inputBundle: EquityBriefInput | null;
    claimedAt: Date;
  } | null> {
    const brief = schema.equityResearchBrief;
    const [row] = await db.update(brief)
      .set({
        status: "generating",
        // PostgreSQL has microseconds but JavaScript Date has milliseconds.
        // Advance the fence even on simultaneous reclaims or clock rollback.
        updatedAt: sql`greatest(date_trunc('milliseconds', clock_timestamp()),
          date_trunc('milliseconds', ${brief.updatedAt}) + interval '1 millisecond')`,
      })
      .where(and(
        eq(brief.id, briefId),
        eq(brief.generationId, generationId),
        eq(brief.kind, "generated"),
        inArray(brief.status, ["queued", "generating"]),
      ))
      .returning();
    return row ? { brief: mapBrief(row), inputBundle: row.inputBundle, claimedAt: row.updatedAt } : null;
  }

  async finishBriefGeneration(
    input: { briefId: string; generationId: string; claimedAt: Date } & (
      | { status: "available"; sections: EquityBrief["sections"] }
      | { status: "failed"; failureCode: string }
    ),
  ): Promise<boolean> {
    const brief = schema.equityResearchBrief;
    const [row] = await db.update(brief)
      .set({
        status: input.status,
        ...(input.status === "available" ? { sections: input.sections, failureCode: null } : { failureCode: input.failureCode }),
        updatedAt: new Date(),
      })
      .where(and(
        eq(brief.id, input.briefId),
        eq(brief.generationId, input.generationId),
        eq(brief.kind, "generated"),
        inArray(brief.status, ["queued", "generating"]),
        sql`date_trunc('milliseconds', ${brief.updatedAt}) = ${input.claimedAt.toISOString()}::timestamptz`,
      ))
      .returning({ id: brief.id });
    return row !== undefined;
  }

  async listPendingBriefGenerations(
    before: Date,
    limit: number,
  ): Promise<Array<{ briefId: string; generationId: string; claimedAt: Date }>> {
    const brief = schema.equityResearchBrief;
    return db.select({ briefId: brief.id, generationId: brief.generationId, claimedAt: brief.updatedAt })
      .from(brief)
      .where(sql`${brief.kind} = 'generated' and ${brief.status} in ('queued', 'generating')
        and ${brief.updatedAt} < ${before.toISOString()}::timestamptz`)
      .orderBy(brief.updatedAt, brief.id)
      .limit(limit);
  }

  async getOperationsSnapshot(): Promise<EquityOperationsSnapshot> {
    type ProviderRow = {
      provider: string;
      resource_type: string;
      successes: number;
      failures: number;
      last_success_at: string | null;
      last_attempt_at: string | null;
      oldest_due_at: string | null;
      paused_until: string | null;
    };
    type IdentityRow = { pending: number; review: number; unresolved: number; resolved: number };
    type DocumentRow = { pending: number; failed: number; stored_bytes: number };
    type StaleRow = {
      issuer_id: string;
      legal_name: string;
      cik: string | null;
      coverage_tier: EquitySecuritySummary["coverageTier"];
      last_success_at: string | null;
    };
    type ReviewRow = {
      link_id: string;
      chain_id: number;
      token_address: string;
      rhj_asset_id: string | null;
      subject_isin: string | null;
      current_security_id: string | null;
      token_symbol: string;
      token_name: string;
      status: EquitySecuritySummary["identityStatus"];
      security_type: EquitySecuritySummary["securityType"] | null;
      adr_ratio: string | null;
      adr_quote_basis: EquitySecuritySummary["adrQuoteBasis"] | null;
      shares_basis: EquitySecuritySummary["sharesBasis"] | null;
      top_score: string | null;
      candidate_count: number;
      candidates: unknown;
      updated_at: string;
    };
    type DecisionRow = {
      id: string;
      link_id: string;
      candidate_id: string | null;
      security_id: string | null;
      token_symbol: string;
      decision: string;
      actor: string;
      reason: string;
      prior_state: unknown;
      next_state: unknown;
      evidence: unknown;
      created_at: string;
    };
    const [
      providers,
      identity,
      documents,
      staleIssuers,
      reviewCandidates,
      identityDecisions,
      versions,
      diagnostics,
      coverage,
    ] = await Promise.all([
      db.execute<ProviderRow>(sql`
        with known(provider) as (values ('sec'::text), ('openfigi'::text), ('ecb'::text)),
        resources as (
          select s.provider, s.resource_type,
            count(*) filter (where s.last_success_at is not null)::int as successes,
            count(*) filter (where s.consecutive_failures > 0)::int as failures,
            max(s.last_success_at) as last_success_at,
            max(s.last_attempt_at) as last_attempt_at,
            min(s.next_due_at) as oldest_due_at
          from equity_sync_state s
          where s.resource_type <> 'provider_control'
          group by s.provider, s.resource_type
        ), controls as (
          select provider,
            max(next_due_at) filter (where last_error_category = 'operator_paused') as paused_until
          from equity_sync_state
          where resource_type = 'provider_control' and entity_id = 'global'
          group by provider
        )
        select k.provider, coalesce(r.resource_type, 'not_initialized') as resource_type,
          coalesce(r.successes, 0)::int as successes,
          coalesce(r.failures, 0)::int as failures,
          r.last_success_at, r.last_attempt_at, r.oldest_due_at, c.paused_until
        from known k
        left join resources r on r.provider = k.provider
        left join controls c on c.provider = k.provider
        order by k.provider, r.resource_type nulls first
      `),
      db.execute<IdentityRow>(sql`
        select
          count(*) filter (where status = 'unresolved')::int as pending,
          count(*) filter (where status = 'review')::int as review,
          count(*) filter (where status in ('unresolved', 'review'))::int as unresolved,
          count(*) filter (where status = 'resolved')::int as resolved
        from equity_token_security_links link
        join chain_token_registry token
          on token.chain_id = link.chain_id and lower(token.address) = link.token_address
        where token.source_type = 'rhj' and token.asset_status = 'active'
      `),
      db.execute<DocumentRow>(sql`
        select
          count(*) filter (where extraction_status = 'pending')::int as pending,
          count(*) filter (where extraction_status in ('failed', 'too_large'))::int as failed,
          count(*) filter (where storage_key is not null)::bigint as stored_bytes
        from equity_filing_documents
      `),
      db.execute<StaleRow>(sql`
        select i.id as issuer_id, i.legal_name, i.cik, i.coverage_tier,
          max(s.last_success_at) as last_success_at
        from equity_issuers i
        left join equity_sync_state s
          on s.provider = 'sec' and s.resource_type = 'submissions' and s.entity_id = i.id::text
        where exists (
          select 1
          from equity_securities active_security
          join equity_token_security_links active_link on active_link.security_id = active_security.id
          join chain_token_registry active_token
            on active_token.chain_id = active_link.chain_id
           and lower(active_token.address) = active_link.token_address
          where active_security.issuer_id = i.id
            and active_token.source_type = 'rhj'
            and active_token.asset_status = 'active'
        )
        group by i.id
        having max(s.last_success_at) is null or max(s.last_success_at) < now() - interval '24 hours'
        order by max(s.last_success_at) asc nulls first, i.legal_name
        limit 100
      `),
      db.execute<ReviewRow>(sql`
        select l.id as link_id, l.chain_id, l.token_address, l.rhj_asset_id,
          coalesce(r.isin, r.metadata->>'isin', r.metadata->>'underlyingIsin') as subject_isin,
          l.security_id as current_security_id,
          coalesce(r.symbol, 'N/A') as token_symbol,
          coalesce(r.name, l.rhj_asset_id, l.token_address) as token_name,
          l.status, s.security_type, s.adr_ratio, s.adr_quote_basis, s.shares_basis,
          max(c.score)::text as top_score, count(c.id)::int as candidate_count,
          coalesce(jsonb_agg(jsonb_build_object(
            'id', c.id,
            'provider', c.provider,
            'providerId', c.provider_security_id,
            'name', coalesce(c.candidate->>'name', 'Unknown candidate'),
            'ticker', c.candidate->>'ticker',
            'exchange', c.candidate->>'exchange',
            'cik', c.candidate->>'cik',
            'isin', c.candidate->>'isin',
            'figi', c.candidate->>'figi',
            'securityType', coalesce(c.candidate->>'securityType', 'other'),
            'score', c.score::text,
            'contradictions', c.contradictions
          ) order by c.score desc, c.created_at) filter (where c.id is not null), '[]'::jsonb) as candidates,
          l.updated_at
        from equity_token_security_links l
        left join chain_token_registry r on r.chain_id = l.chain_id and lower(r.address) = l.token_address
        left join equity_securities s on s.id = l.security_id
        join chain_token_registry active_token
          on active_token.chain_id = l.chain_id and lower(active_token.address) = l.token_address
        left join equity_identity_candidates c on c.token_link_id = l.id and c.superseded_at is null
        where active_token.source_type = 'rhj'
          and active_token.asset_status = 'active'
          and (
            l.status in ('review', 'unresolved')
            or (
              l.status = 'resolved' and (
                s.issuer_id is null
                or s.shares_basis = 'unknown'
                or (s.security_type = 'adr' and (s.adr_ratio is null or s.adr_quote_basis = 'unknown'))
              )
            )
          )
        group by l.id, r.symbol, r.name, r.isin, r.metadata, s.id
        order by (l.status in ('review', 'unresolved')) desc, max(c.score) desc nulls last, l.updated_at
        limit 100
      `),
      db.execute<DecisionRow>(sql`
        select decision.id, decision.token_link_id as link_id,
          decision.candidate_id, decision.security_id,
          coalesce(token.symbol, security.primary_ticker, security.display_name, link.rhj_asset_id, link.token_address) as token_symbol,
          decision.decision, decision.actor, decision.reason,
          decision.prior_state, decision.next_state, decision.evidence,
          decision.created_at
        from equity_identity_decisions decision
        join equity_token_security_links link on link.id = decision.token_link_id
        left join equity_securities security on security.id = decision.security_id
        left join chain_token_registry token
          on token.chain_id = link.chain_id and lower(token.address) = link.token_address
        order by decision.created_at desc, decision.id desc
        limit 50
      `),
      db.execute<{ version: string; count: number }>(sql`
        select normalizer_version as version, count(*)::int as count
        from equity_financial_observations where current = true
        group by normalizer_version order by count(*) desc
      `),
      db.execute<{ reason: string; count: number }>(sql`
        select reason.value as reason, count(*)::int as count
        from equity_normalization_diagnostics d
        cross join lateral jsonb_array_elements_text(d.rejected_reasons) reason(value)
        where d.normalizer_version in (
          select distinct o.normalizer_version
          from equity_financial_observations o
          where o.current = true
        )
        group by reason.value
        order by count(*) desc, reason.value
        limit 50
      `),
      this.coverageSummary(),
    ]);
    const id = identity.rows[0];
    const docs = documents.rows[0];
    return {
      generatedAt: new Date().toISOString(),
      queue: { waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 },
      failedJobs: [],
      providers: providers.rows.map((row) => ({
        provider: row.provider,
        resourceType: row.resource_type,
        successes: numberValue(row.successes),
        failures: numberValue(row.failures),
        lastSuccessAt: asIso(row.last_success_at),
        lastAttemptAt: asIso(row.last_attempt_at),
        oldestDueAt: asIso(row.oldest_due_at),
        pausedUntil: asIso(row.paused_until),
      })),
      identity: {
        pending: numberValue(id?.pending),
        review: numberValue(id?.review),
        unresolved: numberValue(id?.unresolved),
        resolved: numberValue(id?.resolved),
      },
      coverage,
      documents: {
        pending: numberValue(docs?.pending),
        failed: numberValue(docs?.failed),
        storedBytes: numberValue(docs?.stored_bytes),
      },
      staleIssuers: staleIssuers.rows.map((row) => ({
        issuerId: row.issuer_id,
        legalName: row.legal_name,
        cik: row.cik,
        coverageTier: row.coverage_tier,
        lastSuccessAt: asIso(row.last_success_at),
      })),
      reviewCandidates: reviewCandidates.rows.map((row) => ({
        linkId: row.link_id,
        chainId: numberValue(row.chain_id),
        tokenAddress: row.token_address,
        rhjAssetId: row.rhj_asset_id,
        subjectIsin: row.subject_isin,
        currentSecurityId: row.current_security_id,
        tokenSymbol: row.token_symbol,
        tokenName: row.token_name,
        status: row.status,
        securityType: row.security_type,
        adrRatio: row.adr_ratio,
        adrQuoteBasis: row.adr_quote_basis ?? "unknown",
        sharesBasis: row.shares_basis ?? "unknown",
        topScore: row.top_score,
        candidateCount: numberValue(row.candidate_count),
        candidates: jsonArray<Record<string, unknown>>(row.candidates)
          .slice(0, 10)
          .flatMap((candidate) => {
            const parsed = equityIdentityReviewCandidateSchema.safeParse(candidate);
            return parsed.success ? [parsed.data] : [];
          }),
        updatedAt: asIso(row.updated_at) ?? new Date(0).toISOString(),
      })),
      identityDecisions: identityDecisions.rows.map((row) => ({
        id: row.id,
        linkId: row.link_id,
        candidateId: row.candidate_id,
        securityId: row.security_id,
        tokenSymbol: row.token_symbol,
        decision: row.decision,
        actor: row.actor,
        reason: row.reason,
        priorState: jsonRecord<Record<string, unknown>>(row.prior_state),
        nextState: jsonRecord<Record<string, unknown>>(row.next_state),
        evidence: jsonRecord<Record<string, unknown>>(row.evidence),
        createdAt: asIso(row.created_at) ?? new Date(0).toISOString(),
      })),
      normalizerVersions: versions.rows.map((row) => ({ version: row.version, count: numberValue(row.count) })),
      normalizationDiagnostics: diagnostics.rows.map((row) => ({ reason: row.reason, count: numberValue(row.count) })),
      telemetry: [],
    };
  }

  async setProviderPaused(provider: string, pausedUntil: Date | null): Promise<void> {
    await db
      .insert(schema.equitySyncState)
      .values({
        provider,
        resourceType: "provider_control",
        entityId: "global",
        nextDueAt: pausedUntil,
        lastErrorCategory: pausedUntil ? "operator_paused" : null,
      })
      .onConflictDoUpdate({
        target: [schema.equitySyncState.provider, schema.equitySyncState.resourceType, schema.equitySyncState.entityId],
        set: {
          nextDueAt: pausedUntil,
          lastErrorCategory: pausedUntil ? "operator_paused" : null,
          updatedAt: new Date(),
        },
      });
  }

  async resetIssuerSyncFailures(issuerId: string): Promise<number> {
    const result = await db.execute<{ provider: string }>(sql`
      update equity_sync_state
      set consecutive_failures = 0,
          last_error_category = null,
          next_due_at = now(),
          updated_at = now()
      where provider = 'sec'
        and (entity_id = ${issuerId} or entity_id like ${`${issuerId}:%`})
        and (consecutive_failures > 0 or last_error_category is not null)
      returning provider
    `);
    return result.rows.length;
  }

  async isProviderPaused(provider: string): Promise<boolean> {
    const [row] = await db
      .select({ pausedUntil: schema.equitySyncState.nextDueAt, category: schema.equitySyncState.lastErrorCategory })
      .from(schema.equitySyncState)
      .where(
        and(
          eq(schema.equitySyncState.provider, provider),
          eq(schema.equitySyncState.resourceType, "provider_control"),
          eq(schema.equitySyncState.entityId, "global"),
        ),
      )
      .limit(1);
    return row?.category === "operator_paused" && Boolean(row.pausedUntil && row.pausedUntil > new Date());
  }

  async setManualIdentityDecision(input: {
    actor: string;
    linkId: string;
    securityId: string | null;
    candidateId?: string | null;
    reason: string;
    adrRatio?: string | null;
    adrQuoteBasis?: EquitySecuritySummary["adrQuoteBasis"];
    sharesBasis?: EquitySecuritySummary["sharesBasis"];
  }): Promise<string> {
    if (input.candidateId) {
      const [row] = await db
        .select({ candidate: schema.equityIdentityCandidate.candidate })
        .from(schema.equityIdentityCandidate)
        .where(
          and(
            eq(schema.equityIdentityCandidate.id, input.candidateId),
            eq(schema.equityIdentityCandidate.tokenLinkId, input.linkId),
            sql`${schema.equityIdentityCandidate.supersededAt} is null`,
          ),
        )
        .limit(1);
      const parsed = scoredIdentityCandidateSchema.safeParse(row?.candidate);
      if (!parsed.success) throw new Error("Equity identity candidate not found or invalid");
      const accepted = { ...parsed.data, status: "resolved" as const };
      const securityId = await this.saveIdentityResolution(
        input.linkId,
        {
          status: "resolved",
          accepted,
          candidates: [accepted],
          method: "curated_override",
          locked: true,
          reason: input.reason,
          adrRatio: input.adrRatio ?? null,
          adrQuoteBasis: input.adrQuoteBasis ?? "unknown",
          sharesBasis: input.sharesBasis ?? "unknown",
        },
        input.actor,
      );
      if (!securityId) throw new Error("Unable to persist selected identity candidate");
      return this.setManualIdentityDecision({
        actor: input.actor,
        linkId: input.linkId,
        securityId,
        reason: input.reason,
        ...(input.adrRatio !== undefined ? { adrRatio: input.adrRatio } : {}),
        ...(input.adrQuoteBasis !== undefined ? { adrQuoteBasis: input.adrQuoteBasis } : {}),
        ...(input.sharesBasis !== undefined ? { sharesBasis: input.sharesBasis } : {}),
      });
    }
    return withTransaction(async (tx) => {
      const linkResult = await tx.execute<{
        id: string;
        chain_id: number;
        token_address: string;
        rhj_asset_id: string | null;
        security_id: string | null;
        resolution_method: string | null;
        confidence: string | null;
        status: EquitySecuritySummary["identityStatus"];
        locked: boolean;
        evidence: unknown;
        resolved_at: string | null;
        resolved_by: string | null;
        placeholder: boolean;
        token_name: string;
        expected_type: EquitySecuritySummary["securityType"];
      }>(sql`
        select l.id, l.chain_id, l.token_address, l.rhj_asset_id, l.security_id,
          l.resolution_method, l.confidence::text, l.status, l.locked,
          l.evidence, l.resolved_at, l.resolved_by,
          coalesce(s.slug like 'token-%' and s.issuer_id is null and s.identity_status <> 'resolved', false) as placeholder,
          coalesce(r.name, r.symbol, 'Unknown security') as token_name,
          case
            when lower(coalesce(r.metadata->>'securityType', '')) in ('common_stock','preferred_stock','adr','etf','fund','unit','private','other')
              then lower(r.metadata->>'securityType')::equity_security_type
            when lower(coalesce(r.name, '')) like '% etf%' then 'etf'::equity_security_type
            else 'other'::equity_security_type
          end as expected_type
        from equity_token_security_links l
        left join equity_securities s on s.id = l.security_id
        left join chain_token_registry r on r.chain_id = l.chain_id and lower(r.address) = l.token_address
        where l.id = ${input.linkId}
        for update of l
      `);
      const link = linkResult.rows[0];
      if (!link) throw new Error("Equity identity link not found");
      const priorState = {
        securityId: link.security_id,
        resolutionMethod: link.resolution_method,
        confidence: link.confidence,
        status: link.status,
        locked: link.locked,
        evidence: jsonRecord<Record<string, unknown>>(link.evidence),
        resolvedAt: asIso(link.resolved_at),
        resolvedBy: link.resolved_by,
      };
      if (input.securityId) {
        const target = await tx
          .select({ id: schema.equitySecurity.id })
          .from(schema.equitySecurity)
          .where(eq(schema.equitySecurity.id, input.securityId))
          .limit(1);
        if (!target[0]) throw new Error("Equity identity security not found");
      }
      const existing = await tx
        .select({ id: schema.equityIdentityOverride.id })
        .from(schema.equityIdentityOverride)
        .where(
          or(
            link.rhj_asset_id ? eq(schema.equityIdentityOverride.rhjAssetId, link.rhj_asset_id) : sql`false`,
            and(
              eq(schema.equityIdentityOverride.chainId, numberValue(link.chain_id)),
              eq(schema.equityIdentityOverride.tokenAddress, link.token_address),
            ),
          ),
        )
        .limit(1);
      const overrideValues = {
        rhjAssetId: link.rhj_asset_id,
        chainId: numberValue(link.chain_id),
        tokenAddress: link.token_address,
        securityId: input.securityId,
        override: {
          decision: input.securityId ? "resolved" : "rejected",
          ...(input.adrRatio !== undefined ? { adrRatio: input.adrRatio } : {}),
          ...(input.adrQuoteBasis !== undefined ? { adrQuoteBasis: input.adrQuoteBasis } : {}),
          ...(input.sharesBasis !== undefined ? { sharesBasis: input.sharesBasis } : {}),
        },
        reason: input.reason,
        locked: true,
        createdBy: input.actor,
        updatedAt: new Date(),
      };
      let overrideId: string;
      if (existing[0]) {
        await tx
          .update(schema.equityIdentityOverride)
          .set(overrideValues)
          .where(eq(schema.equityIdentityOverride.id, existing[0].id));
        overrideId = existing[0].id;
      } else {
        const [insertedOverride] = await tx
          .insert(schema.equityIdentityOverride)
          .values(overrideValues)
          .returning({ id: schema.equityIdentityOverride.id });
        if (!insertedOverride) throw new Error("Unable to persist equity identity override");
        overrideId = insertedOverride.id;
      }
      let linkedSecurityId = input.securityId;
      const oldPlaceholderId = link.placeholder ? link.security_id : null;
      if (!linkedSecurityId) {
        if (oldPlaceholderId) {
          linkedSecurityId = oldPlaceholderId;
        } else {
          const placeholder = await tx.execute<{ id: string }>(sql`
            insert into equity_securities (
              slug, security_type, display_name, identity_status, created_at, updated_at
            ) values (
              ${`token-unresolved-${numberValue(link.chain_id)}-${link.token_address.replace(/^0x/i, "").toLowerCase()}`},
              ${link.expected_type}::equity_security_type,
              ${link.token_name}, 'unresolved', now(), now()
            )
            on conflict (slug) do update set
              display_name = excluded.display_name,
              security_type = excluded.security_type,
              identity_status = 'unresolved',
              updated_at = now()
            returning id
          `);
          linkedSecurityId = placeholder.rows[0]?.id ?? null;
        }
      }
      if (!linkedSecurityId) throw new Error("Unable to preserve equity token research identity");
      if (
        input.securityId &&
        (input.adrRatio !== undefined || input.adrQuoteBasis !== undefined || input.sharesBasis !== undefined)
      ) {
        await tx
          .update(schema.equitySecurity)
          .set({
            ...(input.adrRatio !== undefined ? { adrRatio: input.adrRatio } : {}),
            ...(input.adrQuoteBasis !== undefined ? { adrQuoteBasis: input.adrQuoteBasis } : {}),
            ...(input.sharesBasis !== undefined ? { sharesBasis: input.sharesBasis } : {}),
            dataVersion: sql`${schema.equitySecurity.dataVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(schema.equitySecurity.id, input.securityId));
      }
      await tx
        .update(schema.equityTokenSecurityLink)
        .set({
          securityId: linkedSecurityId,
          status: input.securityId ? "resolved" : "rejected",
          resolutionMethod: "manual",
          confidence: input.securityId ? "1" : null,
          locked: true,
          evidence: { reason: input.reason, actor: input.actor },
          resolvedAt: new Date(),
          resolvedBy: input.actor,
          updatedAt: new Date(),
        })
        .where(eq(schema.equityTokenSecurityLink.id, input.linkId));
      if (oldPlaceholderId && input.securityId && oldPlaceholderId !== input.securityId) {
        await tx.execute(sql`
          insert into equity_security_aliases (
            security_id, alias_type, value, normalized_value, source,
            valid_from, valid_to, created_at
          )
          select ${input.securityId}, alias_type, value, normalized_value, source,
                 valid_from, valid_to, created_at
          from equity_security_aliases
          where security_id = ${oldPlaceholderId}
          on conflict (security_id, alias_type, normalized_value, source) do nothing
        `);
        await tx.execute(sql`
          delete from equity_securities s
          where s.id = ${oldPlaceholderId}
            and s.issuer_id is null
            and not exists (select 1 from equity_token_security_links l where l.security_id = s.id)
        `);
      }
      await tx
        .update(schema.equityIdentityCandidate)
        .set({
          reviewStatus: input.securityId ? "accepted_by_override" : "rejected",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.equityIdentityCandidate.tokenLinkId, input.linkId),
            sql`${schema.equityIdentityCandidate.supersededAt} is null`,
          ),
        );
      await tx.insert(schema.equityIdentityDecision).values({
        tokenLinkId: input.linkId,
        candidateId: null,
        securityId: linkedSecurityId,
        decision: input.securityId ? "manual_resolved" : "manual_rejected",
        actor: input.actor,
        reason: input.reason,
        priorState,
        nextState: {
          securityId: linkedSecurityId,
          resolutionMethod: "manual",
          confidence: input.securityId ? "1" : null,
          status: input.securityId ? "resolved" : "rejected",
          locked: true,
          resolvedBy: input.actor,
          adrRatio: input.adrRatio ?? null,
          adrQuoteBasis: input.adrQuoteBasis ?? "unknown",
          sharesBasis: input.sharesBasis ?? "unknown",
        },
        evidence: {
          overrideId,
          rhjAssetId: link.rhj_asset_id,
          chainId: numberValue(link.chain_id),
          tokenAddress: link.token_address,
          override: overrideValues.override,
        },
      });
      this.invalidateCoverageCache();
      return linkedSecurityId;
    });
  }

  private async coverageSummary(): Promise<EquityCoverageSummary> {
    const now = Date.now();
    if (this.coverageCache && now - this.coverageCache.at < COVERAGE_SUMMARY_TTL_MS) {
      return this.coverageCache.value;
    }
    const result = await db.execute<{
      total: number;
      full: number;
      fundamentals_partial: number;
      filings_only: number;
      fund: number;
      market_only: number;
      unsupported: number;
      unresolved: number;
      foreign_count: number;
      private_count: number;
    }>(sql`
      select count(*)::int as total,
        count(*) filter (where i.coverage_tier = 'full')::int as full,
        count(*) filter (where i.coverage_tier = 'fundamentals_partial')::int as fundamentals_partial,
        count(*) filter (where i.coverage_tier = 'filings_only')::int as filings_only,
        count(*) filter (where i.coverage_tier = 'fund')::int as fund,
        count(*) filter (where i.coverage_tier = 'market_only' or i.id is null)::int as market_only,
        count(*) filter (where i.coverage_tier = 'unsupported')::int as unsupported,
        count(*) filter (where l.status <> 'resolved')::int as unresolved,
        count(*) filter (where i.filing_regime = 'foreign_private')::int as foreign_count,
        count(*) filter (where i.filing_regime = 'private' or s.security_type = 'private')::int as private_count
      from equity_securities s
      join lateral (
        select link.status, link.chain_id, link.token_address
        from equity_token_security_links link
        where link.security_id = s.id
        order by exists (
          select 1 from chain_token_registry active_candidate
          where active_candidate.chain_id = link.chain_id
            and lower(active_candidate.address) = link.token_address
            and active_candidate.source_type = 'rhj'
            and active_candidate.asset_status = 'active'
        ) desc, link.locked desc, link.confidence desc nulls last, link.created_at, link.id
        limit 1
      ) l on true
      left join equity_issuers i on i.id = s.issuer_id
      where exists (
        select 1 from chain_token_registry token
        where token.chain_id = l.chain_id and lower(token.address) = l.token_address
          and token.source_type = 'rhj' and token.asset_status = 'active'
      )
    `);
    const row = result.rows[0];
    const summary: EquityCoverageSummary = {
      total: numberValue(row?.total),
      full: numberValue(row?.full),
      fundamentalsPartial: numberValue(row?.fundamentals_partial),
      filingsOnly: numberValue(row?.filings_only),
      funds: numberValue(row?.fund),
      marketOnly: numberValue(row?.market_only),
      unsupported: numberValue(row?.unsupported),
      unresolved: numberValue(row?.unresolved),
      foreign: numberValue(row?.foreign_count),
      private: numberValue(row?.private_count),
    };
    this.coverageCache = { value: summary, at: now };
    return summary;
  }
}
