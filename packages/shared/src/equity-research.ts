import { z } from "zod";

/**
 * Cross-process Equity Research contracts. Decimal values remain strings at
 * every boundary so callers never accidentally introduce binary floating
 * point into financial calculations.
 */
export const signedDecimalStringSchema = z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/, "Expected a decimal string");
const nonNegativeDecimalStringSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/, "Expected a non-negative decimal string");
export const positiveDecimalStringSchema = nonNegativeDecimalStringSchema.refine(
  (value) => !/^0(?:\.0+)?$/.test(value),
  "Expected a positive decimal string",
);
const equityTokenAddressSchema = z.string().regex(/^0x[0-9a-f]{40}$/);

export const equityCoverageTierSchema = z.enum([
  "full",
  "fundamentals_partial",
  "filings_only",
  "fund",
  "market_only",
  "unsupported",
]);
export type EquityCoverageTier = z.infer<typeof equityCoverageTierSchema>;

export const equityFilingRegimeSchema = z.enum(["domestic", "foreign_private", "fund", "private", "unknown"]);
export type EquityFilingRegime = z.infer<typeof equityFilingRegimeSchema>;

export const equitySecurityTypeSchema = z.enum([
  "common_stock",
  "preferred_stock",
  "adr",
  "etf",
  "fund",
  "unit",
  "private",
  "other",
]);
export type EquitySecurityType = z.infer<typeof equitySecurityTypeSchema>;

/** Explicit basis metadata prevents issuer-level shares and ADR quotes from
 * being combined unless the relationship has been reviewed. */
export const equityAdrQuoteBasisSchema = z.enum(["adr", "ordinary", "unknown"]);
export type EquityAdrQuoteBasis = z.infer<typeof equityAdrQuoteBasisSchema>;
export const equitySharesBasisSchema = z.enum(["security_class", "issuer_total", "adr", "ordinary", "unknown"]);
export type EquitySharesBasis = z.infer<typeof equitySharesBasisSchema>;

export const equityIdentityStatusSchema = z.enum(["resolved", "review", "rejected", "unresolved"]);
export type EquityIdentityStatus = z.infer<typeof equityIdentityStatusSchema>;

const equityPeriodicitySchema = z.enum(["quarter", "annual", "ttm", "instant"]);
export type EquityPeriodicity = z.infer<typeof equityPeriodicitySchema>;

const equityDerivationSchema = z.enum([
  "direct",
  "ytd_difference",
  "annual_minus_quarters",
  "sum",
  "ratio",
  "manual",
]);
export const equityMetricKeySchema = z.enum([
  "revenue",
  "cost_of_revenue",
  "gross_profit",
  "operating_income",
  "net_income",
  "net_income_common",
  "eps_basic",
  "eps_diluted",
  "weighted_shares_basic",
  "weighted_shares_diluted",
  "cash",
  "current_assets",
  "current_liabilities",
  "assets",
  "liabilities",
  "equity",
  "preferred_equity",
  "noncontrolling_interest",
  "common_equity",
  "short_term_debt",
  "long_term_debt",
  "total_debt",
  "net_debt",
  "operating_cash_flow",
  "capital_expenditure",
  "share_repurchases",
  "dividends_paid",
  "shares_outstanding",
  "free_cash_flow",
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
  "market_cap",
  "enterprise_value",
  "pe",
  "ps",
  "pb",
  "ev_sales",
  "ev_operating_income",
  "fcf_yield",
  "earnings_yield",
]);
export type EquityMetricKey = z.infer<typeof equityMetricKeySchema>;

const researchProviderSchema = z.enum(["rhj", "sec", "dexscreener", "openfigi", "ecb", "derived", "manual"]);
export type ResearchProvider = z.infer<typeof researchProviderSchema>;

export const equityQualityFlagSchema = z.enum([
  "concept_fallback",
  "period_derived",
  "ytd_difference",
  "q4_derived",
  "restated",
  "unit_mismatch",
  "currency_conversion",
  "stale_quote",
  "stale_shares",
  "share_class_uncertain",
  "adr_ratio_uncertain",
  "specialized_issuer_partial",
  "source_conflict",
  "insufficient_history",
]);
export type EquityQualityFlag = z.infer<typeof equityQualityFlagSchema>;

const researchSourceRefSchema = z.object({
  id: z.string().min(1).max(200),
  provider: researchProviderSchema,
  label: z.string().min(1).max(300),
  url: z.url().optional(),
  retrievedAt: z.iso.datetime(),
  asOf: z.iso.datetime().optional(),
  accessionNumber: z.string().max(30).optional(),
  derivedFrom: z.array(z.string().min(1).max(200)).max(30).optional(),
});
export type ResearchSourceRef = z.infer<typeof researchSourceRefSchema>;

const researchWarningSchema = z.object({
  code: z.string().min(1).max(100),
  message: z.string().min(1).max(500),
});
export type ResearchWarning = z.infer<typeof researchWarningSchema>;

export const researchEnvelopeMetaSchema = z.object({
  generatedAt: z.iso.datetime(),
  dataVersion: z.string().min(1).max(200),
  coverageTier: equityCoverageTierSchema,
  freshestSourceAt: z.iso.datetime().nullable(),
  stale: z.boolean(),
  warnings: z.array(researchWarningSchema),
  sources: z.array(researchSourceRefSchema),
});
export type ResearchEnvelopeMeta = z.infer<typeof researchEnvelopeMetaSchema>;

export type ResearchEnvelope<T> = { data: T; meta: ResearchEnvelopeMeta };

const sourcedDecimalSchema = z.object({
  value: signedDecimalStringSchema.nullable(),
  unit: z.string().min(1).max(32).nullable(),
  currency: z.string().length(3).nullable(),
  sourceIds: z.array(z.string().min(1).max(200)).max(30),
  asOf: z.iso.datetime().nullable(),
  unavailableReason: z.string().max(300).nullable(),
  qualityFlags: z.array(equityQualityFlagSchema),
});

const equityPriceBundleSchema = z.object({
  underlyingReference: z.object({
    value: nonNegativeDecimalStringSchema.nullable(),
    currency: z.string().length(3),
    asOf: z.iso.datetime().nullable(),
    source: z.literal("rhj"),
  }),
  tokenReference: z.object({
    value: nonNegativeDecimalStringSchema.nullable(),
    currency: z.string().length(3),
    asOf: z.iso.datetime().nullable(),
    source: z.literal("rhj"),
  }),
  tokenMarket: z.object({
    value: nonNegativeDecimalStringSchema.nullable(),
    quoteCurrency: z.string().min(1).max(16).nullable(),
    asOf: z.iso.datetime().nullable(),
    source: z.literal("dexscreener"),
    status: z.enum(["initializing", "active", "stale", "no_pair", "unavailable"]),
    pairId: z.string().max(200).nullable(),
    liquidityUsd: nonNegativeDecimalStringSchema.nullable(),
    volume24hUsd: nonNegativeDecimalStringSchema.nullable(),
    spreadToReferencePct: signedDecimalStringSchema.nullable(),
  }),
  valuationInput: z.object({
    value: nonNegativeDecimalStringSchema.nullable(),
    currency: z.string().length(3).nullable(),
    asOf: z.iso.datetime().nullable(),
    sourceRef: z.string().max(200).nullable(),
    reasonUnavailable: z.string().max(300).nullable(),
  }),
});
export type EquityPriceBundle = z.infer<typeof equityPriceBundleSchema>;

const equityIssuerSummarySchema = z.object({
  id: z.string().uuid(),
  cik: z
    .string()
    .regex(/^\d{10}$/)
    .nullable(),
  legalName: z.string().min(1),
  entityType: z.string().nullable(),
  sic: z.string().max(10).nullable(),
  sicDescription: z.string().nullable(),
  sector: z.string().nullable(),
  fiscalYearEnd: z.string().max(8).nullable(),
  filingRegime: equityFilingRegimeSchema,
});
const equitySecuritySummarySchema = z.object({
  id: z.string().uuid(),
  slug: z.string().min(1).max(180),
  displayName: z.string().min(1),
  securityType: equitySecurityTypeSchema,
  primaryTicker: z.string().max(32).nullable(),
  primaryExchange: z.string().max(80).nullable(),
  exchangeMic: z.string().max(12).nullable(),
  isin: z
    .string()
    .regex(/^[A-Z]{2}[A-Z0-9]{9}\d$/)
    .nullable(),
  figi: z.string().max(32).nullable(),
  compositeFigi: z.string().max(32).nullable(),
  shareClassFigi: z.string().max(32).nullable(),
  tradingCurrency: z.string().length(3).nullable(),
  adrRatio: positiveDecimalStringSchema.nullable(),
  adrQuoteBasis: equityAdrQuoteBasisSchema,
  sharesBasis: equitySharesBasisSchema,
  issuerSecurityCount: z.number().int().nonnegative(),
  identityStatus: equityIdentityStatusSchema,
  coverageTier: equityCoverageTierSchema,
  coverageReasons: z.array(z.string().max(200)),
  issuer: equityIssuerSummarySchema.nullable(),
  token: z.object({
    chainId: z.number().int().positive(),
    address: equityTokenAddressSchema,
    rhjAssetId: z.string().min(1).nullable(),
    symbol: z.string().min(1).max(32),
    name: z.string().min(1),
    currentMultiplier: signedDecimalStringSchema.nullable(),
  }),
  latestFilingAt: z.iso.datetime().nullable(),
  dataUpdatedAt: z.iso.datetime().nullable(),
});
export type EquitySecuritySummary = z.infer<typeof equitySecuritySummarySchema>;

const sourcedMetricCalculationInputSchema = z.object({
  key: z.string().min(1).max(80),
  label: z.string().min(1).max(160),
  originalValue: signedDecimalStringSchema.nullable(),
  originalCurrency: z.string().length(3).nullable(),
  calculationValue: signedDecimalStringSchema.nullable(),
  calculationCurrency: z.string().length(3).nullable(),
  unit: z.string().min(1).max(40).nullable(),
  asOf: z.union([z.iso.date(), z.iso.datetime()]).nullable(),
  sourceIds: z.array(z.string().min(1).max(200)).max(30),
  transformation: z.string().max(500).nullable(),
  conversion: z
    .object({
      rate: positiveDecimalStringSchema,
      fromCurrency: z.string().length(3),
      toCurrency: z.string().length(3),
      asOf: z.iso.date(),
      sourceId: z.string().min(1).max(200),
    })
    .nullable(),
});
export type SourcedMetricCalculationInput = z.infer<typeof sourcedMetricCalculationInputSchema>;

export const sourcedMetricSchema = z.object({
  key: equityMetricKeySchema,
  label: z.string().min(1),
  value: signedDecimalStringSchema.nullable(),
  unit: z.string().min(1).nullable(),
  currency: z.string().length(3).nullable(),
  periodicity: equityPeriodicitySchema.nullable(),
  periodEnd: z.iso.date().nullable(),
  sourceIds: z.array(z.string().min(1).max(200)).max(30),
  qualityFlags: z.array(equityQualityFlagSchema),
  formula: z.string().max(500).nullable(),
  unavailableReason: z.string().max(300).nullable(),
  inputs: z.array(sourcedMetricCalculationInputSchema).max(20).optional(),
});
export type SourcedMetric = z.infer<typeof sourcedMetricSchema>;

const equityFinancialObservationSchema = z.object({
  id: z.string().uuid(),
  metricKey: equityMetricKeySchema,
  periodStart: z.iso.date().nullable(),
  periodEnd: z.iso.date(),
  fiscalYear: z.number().int().nullable(),
  fiscalPeriod: z.string().max(12).nullable(),
  periodicity: equityPeriodicitySchema,
  value: signedDecimalStringSchema,
  unit: z.string().min(1),
  currency: z.string().length(3).nullable(),
  derivation: equityDerivationSchema,
  sourceIds: z.array(z.string().min(1).max(200)).max(30),
  accessionNumbers: z.array(z.string().min(1).max(30)).max(20),
  qualityFlags: z.array(equityQualityFlagSchema),
  confidence: z.number().min(0).max(1),
  restated: z.boolean(),
  filedAt: z.iso.date().nullable(),
});
export type EquityFinancialObservation = z.infer<typeof equityFinancialObservationSchema>;

export const equityFinancialsSchema = z.object({
  security: equitySecuritySummarySchema,
  statement: z.enum(["income", "balance", "cash_flow", "shares"]),
  periodicity: z.enum(["quarter", "annual"]),
  observations: z.array(equityFinancialObservationSchema),
});
export type EquityFinancials = z.infer<typeof equityFinancialsSchema>;

const equityFilingSchema = z.object({
  id: z.string().uuid(),
  accessionNumber: z.string().min(1).max(30),
  displayAccession: z.string().min(1).max(30),
  form: z.string().min(1).max(20),
  baseForm: z.string().min(1).max(20),
  amendment: z.boolean(),
  filedDate: z.iso.date(),
  reportDate: z.iso.date().nullable(),
  acceptedAt: z.iso.datetime().nullable(),
  primaryDocument: z.string().max(300).nullable(),
  items: z.array(z.string().max(30)),
  inlineXbrl: z.boolean(),
  sourceUrl: z.url(),
  contentState: z.enum(["metadata_only", "queued", "available", "failed", "too_large"]),
  title: z.string().min(1),
  category: z.enum(["fundamentals", "material_event", "proxy", "insider", "fund", "other"]),
});
export type EquityFiling = z.infer<typeof equityFilingSchema>;

export const equityFilingDocumentSchema = z.object({
  id: z.string().uuid(),
  filingId: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
  filename: z.string().min(1).max(300),
  documentType: z.string().max(50).nullable(),
  description: z.string().max(500).nullable(),
  sourceUrl: z.url(),
  mimeType: z.string().max(100).nullable(),
  extractionStatus: z.enum(["pending", "available", "failed", "too_large", "unsupported"]),
  sanitizedContent: z.string().nullable(),
  retrievedAt: z.iso.datetime().nullable(),
  anchors: z
    .array(
      z.object({
        chunkId: z.string().uuid(),
        ordinal: z.number().int().nonnegative(),
        headingPath: z.array(z.string().min(1).max(300)).max(20),
        characterStart: z.number().int().nonnegative(),
        characterEnd: z.number().int().nonnegative(),
      }),
    )
    .max(500),
  anchorsTruncated: z.boolean(),
});
export type EquityFilingDocument = z.infer<typeof equityFilingDocumentSchema>;

const equityFilingExcerptSchema = z.object({
  chunkId: z.string().uuid(),
  headingPath: z.array(z.string().min(1).max(300)).max(20),
  excerpt: z.string().min(1).max(5_000),
  sourceId: z.string().min(1).max(200),
});
export type EquityFilingExcerpt = z.infer<typeof equityFilingExcerptSchema>;

const equityEventSchema = z.object({
  id: z.string().uuid(),
  type: z.enum([
    "filing",
    "earnings_release",
    "material_8k",
    "insider_transaction",
    "dividend",
    "split",
    "corporate_action",
    "estimated_filing_window",
  ]),
  occurredAt: z.iso.datetime().nullable(),
  announcedAt: z.iso.datetime().nullable(),
  effectiveAt: z.iso.datetime().nullable(),
  title: z.string().min(1),
  summary: z.string().nullable(),
  estimated: z.boolean(),
  confidence: z.number().min(0).max(1),
  sourceIds: z.array(z.string().min(1).max(200)).max(30),
});
export type EquityEvent = z.infer<typeof equityEventSchema>;

/** Immutable, bounded evidence captured before a generated-brief job crosses
 * the queue boundary. Persisting this bundle prevents a later market-data or
 * filing refresh from silently changing the evidence under a pinned run. */
export const equityBriefInputSchema = z.object({
  security: equitySecuritySummarySchema,
  quoteBundle: equityPriceBundleSchema,
  financialTrend: z.array(equityFinancialObservationSchema).max(40),
  metrics: z.array(sourcedMetricSchema).max(100),
  recentEvents: z.array(equityEventSchema).max(20),
  filingExcerpts: z.array(equityFilingExcerptSchema).max(12),
  sources: z.array(researchSourceRefSchema).max(200),
  dataCutoff: z.iso.datetime(),
  inputDataHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type EquityBriefInput = z.infer<typeof equityBriefInputSchema>;

const equityOverviewSchema = z.object({
  security: equitySecuritySummarySchema,
  prices: equityPriceBundleSchema,
  metrics: z.array(sourcedMetricSchema),
  financialTrend: z.array(equityFinancialObservationSchema),
  latestFilings: z.array(equityFilingSchema),
  recentEvents: z.array(equityEventSchema),
  deterministicSummary: z.string().min(1),
  dataGaps: z.array(researchWarningSchema),
});
export type EquityOverview = z.infer<typeof equityOverviewSchema>;

export const equityUniverseQuerySchema = z.object({
  query: z.string().trim().max(120).default(""),
  coverage: z.array(equityCoverageTierSchema).max(8).optional(),
  securityTypes: z.array(equitySecurityTypeSchema).max(12).optional(),
  sectors: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  profitability: z.enum(["profitable", "unprofitable", "unknown"]).optional(),
  growth: z.enum(["growing", "contracting", "flat", "unknown"]).optional(),
  valuation: z.enum(["available", "unavailable"]).optional(),
  liquidity: z.enum(["healthy", "thin", "stale", "unavailable"]).optional(),
  freshness: z.enum(["fresh", "stale", "unknown"]).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type EquityUniverseQuery = z.infer<typeof equityUniverseQuerySchema>;

const equityUniverseRowSchema = z.object({
  security: equitySecuritySummarySchema,
  prices: equityPriceBundleSchema,
  marketCap: sourcedDecimalSchema,
  revenueGrowthTtm: sourcedDecimalSchema,
  operatingMargin: sourcedDecimalSchema,
  latestFiling: equityFilingSchema.nullable(),
  tokenLiquidityStatus: z.enum(["healthy", "thin", "unavailable", "stale"]),
});
export type EquityUniverseRow = z.infer<typeof equityUniverseRowSchema>;

const equityCoverageSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  full: z.number().int().nonnegative(),
  fundamentalsPartial: z.number().int().nonnegative(),
  filingsOnly: z.number().int().nonnegative(),
  funds: z.number().int().nonnegative(),
  marketOnly: z.number().int().nonnegative(),
  unsupported: z.number().int().nonnegative(),
  unresolved: z.number().int().nonnegative(),
  foreign: z.number().int().nonnegative(),
  private: z.number().int().nonnegative(),
});
export type EquityCoverageSummary = z.infer<typeof equityCoverageSummarySchema>;

export const equityUniversePageSchema = z.object({
  items: z.array(equityUniverseRowSchema),
  nextCursor: z.string().nullable(),
  coverage: equityCoverageSummarySchema,
});
export type EquityUniversePage = z.infer<typeof equityUniversePageSchema>;

const equityScreenSortFieldSchema = z.enum([
  "display_name",
  "market_cap",
  "revenue_growth_ttm",
  "operating_margin",
  "fcf_yield",
  "debt_to_equity",
  "token_liquidity_usd",
  "latest_filing_at",
]);
export const equityScreenSchema = z.object({
  filters: z
    .object({
      coverage: z.array(equityCoverageTierSchema).max(8).optional(),
      securityTypes: z.array(equitySecurityTypeSchema).max(12).optional(),
      sectors: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
      marketCapMin: nonNegativeDecimalStringSchema.optional(),
      marketCapMax: nonNegativeDecimalStringSchema.optional(),
      revenueGrowthTtmMin: signedDecimalStringSchema.optional(),
      operatingMarginMin: signedDecimalStringSchema.optional(),
      fcfYieldMin: signedDecimalStringSchema.optional(),
      debtToEquityMax: signedDecimalStringSchema.optional(),
      tokenLiquidityUsdMin: nonNegativeDecimalStringSchema.optional(),
      maxDataAgeHours: z
        .number()
        .int()
        .positive()
        .max(24 * 365)
        .optional(),
      includeUnknown: z.boolean().default(false),
    })
    .default({ includeUnknown: false }),
  sort: z
    .object({ field: equityScreenSortFieldSchema, direction: z.enum(["asc", "desc"]) })
    .default({ field: "market_cap", direction: "desc" }),
  cursor: z.string().max(500).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type EquityScreen = z.infer<typeof equityScreenSchema>;

export const equityCompareInputSchema = z.object({
  securityIds: z.array(z.string().uuid()).min(2).max(4),
});
export type EquityCompareInput = z.infer<typeof equityCompareInputSchema>;

const equityComparisonSchema = z.object({
  securities: z.array(equitySecuritySummarySchema).min(2).max(4),
  rows: z.array(
    z.object({
      metric: equityMetricKeySchema,
      label: z.string(),
      values: z.array(sourcedMetricSchema.nullable()).min(2).max(4),
      applicability: z.array(z.boolean()).min(2).max(4),
    }),
  ),
});
export type EquityComparison = z.infer<typeof equityComparisonSchema>;

export const equityPeerSchema = z.object({
  security: equitySecuritySummarySchema,
  reason: z.enum(["curated", "same_sic", "same_sector", "size_similarity"]),
  score: z.number().min(0),
  metrics: z.array(sourcedMetricSchema),
});
export type EquityPeer = z.infer<typeof equityPeerSchema>;

export const equityWatchlistCreateSchema = z.object({ name: z.string().trim().min(1).max(120) });
export const equityWatchlistUpdateSchema = z.object({ name: z.string().trim().min(1).max(120) });
export const equityWatchlistItemSchema = z.object({ securityId: z.string().uuid() });
export const equityWatchlistSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  itemCount: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type EquityWatchlistSummary = z.infer<typeof equityWatchlistSummarySchema>;
export const equityWatchlistSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  items: z.array(equitySecuritySummarySchema),
  updatedAt: z.iso.datetime(),
});
export type EquityWatchlist = z.infer<typeof equityWatchlistSchema>;
export const equitySavedScreenInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  screen: equityScreenSchema,
});
export const equitySavedScreenSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  screen: equityScreenSchema,
  updatedAt: z.iso.datetime(),
});
export type EquitySavedScreen = z.infer<typeof equitySavedScreenSchema>;
export const equityNoteInputSchema = z.object({
  securityId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(50_000),
  sourceIds: z.array(z.string().min(1).max(200)).max(50).default([]),
  chunkIds: z.array(z.string().uuid()).max(50).default([]),
});
export const equityNoteSchema = equityNoteInputSchema.extend({
  id: z.string().uuid(),
  updatedAt: z.iso.datetime(),
});
export type EquityNote = z.infer<typeof equityNoteSchema>;

export const equityIdentityReviewCandidateSchema = z.object({
  id: z.string().uuid(),
  provider: z.string().min(1),
  providerId: z.string().nullable(),
  name: z.string().min(1),
  ticker: z.string().nullable(),
  exchange: z.string().nullable(),
  cik: z.string().nullable(),
  isin: z.string().nullable(),
  figi: z.string().nullable(),
  securityType: equitySecurityTypeSchema,
  score: signedDecimalStringSchema,
  contradictions: z.array(z.string()),
});

export const equityOperationsSnapshotSchema = z.object({
  generatedAt: z.iso.datetime(),
  queue: z.object({
    waiting: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    delayed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
  }),
  failedJobs: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        attemptsMade: z.number().int().nonnegative(),
        failedReason: z.string().nullable(),
        finishedAt: z.iso.datetime().nullable(),
      }),
    )
    .max(50),
  providers: z.array(
    z.object({
      provider: z.string(),
      resourceType: z.string(),
      successes: z.number().int().nonnegative(),
      failures: z.number().int().nonnegative(),
      lastSuccessAt: z.iso.datetime().nullable(),
      lastAttemptAt: z.iso.datetime().nullable(),
      oldestDueAt: z.iso.datetime().nullable(),
      pausedUntil: z.iso.datetime().nullable(),
    }),
  ),
  identity: z.object({
    pending: z.number().int().nonnegative(),
    review: z.number().int().nonnegative(),
    unresolved: z.number().int().nonnegative(),
    resolved: z.number().int().nonnegative(),
  }),
  coverage: equityCoverageSummarySchema,
  documents: z.object({
    pending: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    storedBytes: z.number().int().nonnegative(),
  }),
  staleIssuers: z.array(
    z.object({
      issuerId: z.string().uuid(),
      legalName: z.string(),
      cik: z.string().nullable(),
      coverageTier: equityCoverageTierSchema,
      lastSuccessAt: z.iso.datetime().nullable(),
    }),
  ),
  reviewCandidates: z.array(
    z.object({
      linkId: z.string().uuid(),
      chainId: z.number().int().positive(),
      tokenAddress: equityTokenAddressSchema,
      rhjAssetId: z.string().nullable(),
      subjectIsin: z.string().nullable(),
      currentSecurityId: z.string().uuid().nullable(),
      tokenSymbol: z.string(),
      tokenName: z.string(),
      status: equityIdentityStatusSchema,
      securityType: equitySecurityTypeSchema.nullable(),
      adrRatio: positiveDecimalStringSchema.nullable(),
      adrQuoteBasis: equityAdrQuoteBasisSchema,
      sharesBasis: equitySharesBasisSchema,
      topScore: z.string().nullable(),
      candidateCount: z.number().int().nonnegative(),
      candidates: z.array(equityIdentityReviewCandidateSchema).max(10),
      updatedAt: z.iso.datetime(),
    }),
  ),
  identityDecisions: z
    .array(
      z.object({
        id: z.string().uuid(),
        linkId: z.string().uuid(),
        candidateId: z.string().uuid().nullable(),
        securityId: z.string().uuid().nullable(),
        tokenSymbol: z.string(),
        decision: z.string().min(1),
        actor: z.string().min(1),
        reason: z.string().min(1),
        priorState: z.record(z.string(), z.unknown()),
        nextState: z.record(z.string(), z.unknown()),
        evidence: z.record(z.string(), z.unknown()),
        createdAt: z.iso.datetime(),
      }),
    )
    .max(50),
  normalizerVersions: z.array(z.object({ version: z.string(), count: z.number().int().nonnegative() })),
  normalizationDiagnostics: z
    .array(
      z.object({
        reason: z.string().min(1),
        count: z.number().int().nonnegative(),
      }),
    )
    .max(50),
  telemetry: z
    .array(
      z.object({
        name: z.string().min(1),
        labels: z.record(z.string(), z.string()),
        kind: z.enum(["counter", "gauge", "observation"]),
        value: z.number().finite(),
        count: z.number().int().nonnegative().optional(),
      }),
    )
    .max(500),
});
export type EquityOperationsSnapshot = z.infer<typeof equityOperationsSnapshotSchema>;

export const equityIdentityDecisionSchema = z
  .object({
    securityId: z.string().uuid().nullable(),
    candidateId: z.string().uuid().nullable().optional(),
    reason: z.string().trim().min(3).max(500),
    adrRatio: positiveDecimalStringSchema.nullable().optional(),
    adrQuoteBasis: equityAdrQuoteBasisSchema.optional(),
    sharesBasis: equitySharesBasisSchema.optional(),
  })
  .superRefine((value, context) => {
    if (value.securityId && value.candidateId) {
      context.addIssue({
        code: "custom",
        path: ["candidateId"],
        message: "Choose either a candidate or an existing security, not both",
      });
    }
  });
export const equityOperationsActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("requeue_identity"), linkId: z.string().uuid() }),
  z.object({ action: z.literal("rebuild_security"), securityId: z.string().uuid() }),
  z.object({ action: z.literal("rebuild_issuer"), issuerId: z.string().uuid() }),
  z.object({ action: z.literal("sync_issuer"), issuerId: z.string().uuid() }),
  z.object({ action: z.literal("retry_failed_job"), jobId: z.string().min(1).max(300) }),
  z.object({
    action: z.literal("pause_provider"),
    provider: z.enum(["sec", "openfigi", "ecb"]),
    pausedUntil: z.iso.datetime().nullable(),
  }),
]);

export const equityBriefSectionSchema = z.object({
  heading: z.enum([
    "Snapshot",
    "Business/issuer context",
    "Financial trend",
    "Balance-sheet/liquidity view",
    "Valuation context",
    "Recent filings and catalysts",
    "Risks/data gaps",
    "Sources",
  ]),
  text: z.string().min(1).max(5_000),
  sourceIds: z.array(z.string().min(1).max(200)).max(30),
});
export const equityBriefSchema = z.object({
  id: z.string().uuid().optional(),
  securityId: z.string().uuid(),
  kind: z.enum(["deterministic", "generated"]),
  status: z.enum(["queued", "generating", "available", "failed"]),
  sections: z.array(equityBriefSectionSchema),
  dataCutoff: z.iso.datetime(),
  inputDataHash: z.string().min(16).max(128),
  modelProvider: z.string().nullable(),
  modelAlias: z.string().nullable(),
  modelId: z.string().nullable(),
  failureCode: z.string().max(300).nullable(),
  createdAt: z.iso.datetime(),
});
export type EquityBrief = z.infer<typeof equityBriefSchema>;

export const equityResearchArtifactSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("equity_research_snapshot"),
    version: z.literal(1),
    overview: equityOverviewSchema,
    sources: z.array(researchSourceRefSchema),
    dataCutoff: z.iso.datetime(),
  }),
  z.object({
    kind: z.literal("equity_financial_series"),
    version: z.literal(1),
    financials: equityFinancialsSchema,
    sources: z.array(researchSourceRefSchema),
    dataCutoff: z.iso.datetime(),
  }),
  z.object({
    kind: z.literal("equity_comparison"),
    version: z.literal(1),
    comparison: equityComparisonSchema,
    sources: z.array(researchSourceRefSchema),
    dataCutoff: z.iso.datetime(),
  }),
  z.object({
    kind: z.literal("equity_filing_list"),
    version: z.literal(1),
    security: equitySecuritySummarySchema,
    filings: z.array(equityFilingSchema).max(50),
    sources: z.array(researchSourceRefSchema),
    dataCutoff: z.iso.datetime(),
  }),
  z.object({
    kind: z.literal("equity_research_sources"),
    version: z.literal(1),
    securityId: z.string().uuid(),
    sources: z.array(researchSourceRefSchema),
    dataCutoff: z.iso.datetime(),
  }),
]);
export type EquityResearchArtifact = z.infer<typeof equityResearchArtifactSchema>;
