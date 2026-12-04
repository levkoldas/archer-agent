import { z } from "zod";
import { getAddress, isAddress } from "viem";

export const analysisModuleIds = [
  "identity",
  "contract",
  "security",
  "supply",
  "holders",
  "activity",
  "market",
  "liquidity",
  "technicals",
  "stock_token",
  "issuer",
  "defi",
  "context",
] as const;
export const analysisModuleSchema = z.enum(analysisModuleIds);
export type AnalysisModule = z.infer<typeof analysisModuleSchema>;
export const analysisSectionIds = [
  "overview",
  "markets",
  "holders",
  "security",
  "tokenomics",
  "underlying",
  "activity",
  "sources",
] as const;
export const analysisSectionSchema = z.enum(analysisSectionIds);
export const analysisAddressSchema = z
  .string()
  .trim()
  .refine((v) => isAddress(v, { strict: true }), "Enter a 20-byte EVM address with a valid mixed-case checksum")
  .transform((v) => getAddress(v));
export const analysisInputSchema = z
  .object({
    address: analysisAddressSchema,
    chainId: z.literal(4663).default(4663),
    historyDays: z.number().int().min(1).max(365).default(30),
    refresh: z.boolean().default(false),
  })
  .strict();
export type AnalysisInput = z.infer<typeof analysisInputSchema>;
export const analysisStatusSchema = z.enum([
  "queued",
  "collecting",
  "calculating",
  "completed",
  "partial",
  "failed",
  "cancelled",
]);
export type AnalysisStatus = z.infer<typeof analysisStatusSchema>;
export const analysisReasonSchema = z.enum([
  "not_contract",
  "unsupported_standard",
  "not_stock_token",
  "unresolved_identity",
  "registry_unavailable",
  "rpc_unavailable",
  "provider_not_configured",
  "unsupported_chain",
  "unsupported_market",
  "provider_rate_limited",
  "provider_error",
  "entitlement_required",
  "schema_drift",
  "not_indexed",
  "incomplete_history",
  "pagination_incomplete",
  "insufficient_observations",
  "no_observed_pool",
  "no_reference_price",
  "incompatible_price_basis",
  "incompatible_timestamps",
  "unknown_decimals",
  "unknown_supply_basis",
  "unverified_document",
  "license_restricted",
  "budget_exhausted",
  "reorg_invalidated",
  "not_applicable",
  "unrecognized_implementation",
  "unverified_binding",
  "zero_denominator",
  "excluded_by_configuration",
]);
export type AnalysisReason = z.infer<typeof analysisReasonSchema>;
export const analysisDecimalSchema = z
  .string()
  .max(512)
  .regex(/^-?\d+(?:\.\d+)?$/);
export const analysisRawSchema = z.string().max(78).regex(/^\d+$/);
const addr = z.string().regex(/^0x[\da-fA-F]{40}$/);
const hash = z.string().regex(/^0x[\da-fA-F]{64}$/);
const digest = z.string().regex(/^[\da-f]{64}$/);
const time = z.iso.datetime();
const safeText = z.string().max(1024);
export const analysisPublicUrlSchema = z
  .string()
  .max(2048)
  .url()
  .refine((v) => {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash;
  }, "Expected a public HTTPS URL without credentials or query tokens");
export const analysisTargetSchema = z.object({
  chainId: z.literal(4663),
  address: addr,
  addressLower: addr,
  contractType: z.enum(["erc20", "erc4626", "erc721", "erc1155", "mixed", "not_contract", "unknown"]),
  issuerStatus: z.enum(["robinhood_registry_listed", "known_ecosystem_asset", "unverified", "conflict", "unknown"]),
  onchainIdentity: z.enum(["verified", "mismatch", "unavailable", "not_applicable"]),
  launchProvenance: z.enum(["archer_attested", "recognized_factory", "unverified_claim", "unknown"]),
  assetUid: hash.nullable(),
  securityId: z.string().uuid().nullable(),
  name: z.string().max(256).nullable(),
  symbol: z.string().max(64).nullable(),
  decimals: z.number().int().min(0).max(255).nullable(),
  facets: z.array(z.enum(["stock", "fund", "stablecoin", "wrapped", "vault", "governance", "launchpad"])).max(7),
});
export type AnalysisTarget = z.infer<typeof analysisTargetSchema>;
export const analysisCoverageRangeSchema = z.object({
  fromBlock: analysisRawSchema.nullable(),
  toBlock: analysisRawSchema.nullable(),
  from: time.nullable(),
  to: time.nullable(),
  complete: z.boolean(),
  observations: z.number().int().nonnegative(),
  policy: z.string().max(240),
});
export const analysisEvidenceSchema = z.object({
  id: z.string().max(100),
  provider: z.string().max(80),
  adapterVersion: z.string().max(40),
  sourceUrl: analysisPublicUrlSchema.nullable(),
  observedAt: time,
  sourceAsOf: time.nullable(),
  chainId: z.union([z.literal(1), z.literal(4663)]).nullable(),
  blockNumber: analysisRawSchema.nullable(),
  blockHash: hash.nullable(),
  transactionHash: hash.nullable(),
  logIndex: z.number().int().nonnegative().nullable(),
  scope: z.enum(["public", "workspace"]),
  payloadHash: digest,
  normalizedHash: digest,
  sourceKind: z.enum([
    "onchain_state",
    "onchain_event",
    "issuer",
    "explorer",
    "market_provider",
    "security_provider",
    "document",
    "derived",
  ]),
  coverage: analysisCoverageRangeSchema,
  licensePolicyId: z.string().max(80),
  exportAllowed: z.boolean(),
  displayAllowed: z.boolean().default(true),
  summarizationAllowed: z.boolean().default(true),
  cacheSeconds: z.number().int().nonnegative().nullable().default(null),
  originalEvidenceExpired: z.boolean(),
  excerpt: z.string().max(1200).nullable(),
});
export type AnalysisEvidence = z.infer<typeof analysisEvidenceSchema>;
export const analysisMetricValueSchema = z.union([
  analysisDecimalSchema,
  z.boolean(),
  safeText,
  z.array(safeText).max(64),
]);
const metricMetadata = z.object({
  id: z.string().max(100),
  moduleId: analysisModuleSchema,
  unit: z.string().max(64),
  basis: z.string().max(200),
  evidenceIds: z.array(z.string().max(100)).max(64),
  formulaId: z.string().max(100),
  formulaVersion: z.literal("1"),
  inputMetricIds: z.array(z.string().max(100)).max(32),
  asOf: time.nullable(),
  freshness: z.enum(["fresh", "stale", "last_session", "unknown"]),
  qualityFlags: z.array(z.string().max(200)).max(20),
  applicability: z.enum(["applicable", "not_applicable", "unknown"]),
});
export const analysisMetricSchema = z.discriminatedUnion("availability", [
  metricMetadata.extend({ availability: z.literal("available"), value: analysisMetricValueSchema }),
  metricMetadata.extend({
    availability: z.literal("partial"),
    value: analysisMetricValueSchema,
    reasonCode: analysisReasonSchema,
    coverage: analysisCoverageRangeSchema,
  }),
  metricMetadata.extend({ availability: z.literal("unavailable"), reasonCode: analysisReasonSchema }),
  metricMetadata.extend({ availability: z.literal("not_applicable"), reasonCode: analysisReasonSchema }),
]);
export type AnalysisMetric = z.infer<typeof analysisMetricSchema>;
export const analysisFindingSchema = z.object({
  id: z.string().max(100),
  ruleId: z.string().max(100),
  ruleVersion: z.literal("1"),
  moduleId: analysisModuleSchema,
  metricIds: z.array(z.string()).max(20),
  severity: z.enum(["critical", "high", "medium", "low", "informational"]),
  confidence: z.enum(["direct", "corroborated", "provider_reported", "heuristic"]),
  title: z.string().max(160),
  explanation: z.string().max(600),
  consequence: z.string().max(400),
  conditions: z.array(z.string().max(200)).max(10),
  evidenceIds: z.array(z.string()).max(64),
  contradictedEvidenceIds: z.array(z.string()).max(64),
  observedAt: time,
  address: addr,
  codeHash: hash.nullable(),
  lifecycle: z.enum(["observed", "changed", "resolved"]),
});
export type AnalysisFinding = z.infer<typeof analysisFindingSchema>;
export const analysisCoverageSchema = z.object({
  known: z.number().int(),
  applicable: z.number().int(),
  partial: z.number().int(),
  unavailable: z.number().int(),
  stale: z.number().int(),
  excluded: z.number().int(),
  unknownApplicability: z.number().int(),
});
export const analysisModuleProgressSchema = z.object({
  moduleId: analysisModuleSchema,
  status: analysisStatusSchema,
  reasonCode: analysisReasonSchema.nullable(),
  coverage: analysisCoverageSchema,
});
export const analysisAnchorSchema = z.object({
  chainId: z.literal(4663),
  blockNumber: analysisRawSchema,
  blockHash: hash,
  blockTimestamp: time,
  finality: z.enum(["latest", "safe", "finalized", "unknown"]),
  finalityEvidenceIds: z.array(z.string()).max(10),
});
export type AnalysisAnchor = z.infer<typeof analysisAnchorSchema>;
export const analysisHolderSchema = z.object({
  kind: z.literal("holder"),
  address: addr,
  balanceRaw: analysisRawSchema,
  sharePct: analysisDecimalSchema.nullable(),
  classification: z.enum(["eoa", "contract", "pool", "bridge", "treasury", "vesting", "burn", "custodian", "unknown"]),
  confidence: z.enum(["direct", "provider_reported", "unknown"]),
  evidenceIds: z.array(z.string()).max(10),
  blockNumber: analysisRawSchema,
});
export const analysisEventTypes = [
  "transfer",
  "mint",
  "burn",
  "swap",
  "liquidity_add",
  "liquidity_remove",
  "upgrade",
  "ownership",
  "role",
  "multiplier",
  "bridge",
  "launch",
  "governance",
] as const;
export const analysisEventSchema = z.object({
  kind: z.literal("event"),
  id: z.string().max(200),
  eventType: z.enum(analysisEventTypes),
  blockNumber: analysisRawSchema,
  blockHash: hash,
  timestamp: time,
  transactionHash: hash,
  logIndex: z.number().int().nonnegative(),
  from: addr.nullable(),
  to: addr.nullable(),
  amountRaw: analysisRawSchema.nullable(),
  label: z.string().max(200),
  evidenceIds: z.array(z.string()).max(10),
  canonical: z.boolean(),
});
export type AnalysisEvent = z.infer<typeof analysisEventSchema>;
export const analysisPoolSchema = z.object({
  kind: z.literal("pool"),
  id: z.string().max(200),
  provider: z.string().max(80),
  protocol: z.string().max(80),
  poolType: z.enum(["v2", "v3", "v4", "rfq", "orderbook", "unknown"]),
  address: z.string().max(100),
  manager: addr.nullable(),
  token0: addr,
  token1: addr,
  targetIsBase: z.boolean(),
  priceUsd: analysisDecimalSchema.nullable(),
  liquidityUsd: analysisDecimalSchema.nullable(),
  volume24hUsd: analysisDecimalSchema.nullable(),
  buys24h: z.number().int().nonnegative().nullable(),
  sells24h: z.number().int().nonnegative().nullable(),
  createdAt: time.nullable(),
  observedAt: time,
  verified: z.boolean(),
  feePips: analysisDecimalSchema.nullable(),
  hook: addr.nullable(),
  qualityFlags: z.array(z.string().max(200)).max(20),
  evidenceIds: z.array(z.string()).max(10),
});
export type AnalysisPool = z.infer<typeof analysisPoolSchema>;
export const analysisQuoteSchema = z.object({
  kind: z.literal("depth"),
  poolId: z.string().max(200),
  side: z.enum(["buy", "sell"]),
  notionalUsd: analysisDecimalSchema,
  inputQuantity: analysisDecimalSchema,
  outputQuantity: analysisDecimalSchema,
  effectivePriceUsd: analysisDecimalSchema,
  impactPct: analysisDecimalSchema.nullable(),
  quoteType: z.enum([
    "constant_product_model",
    "concentrated_liquidity_model",
    "eth_call",
    "indicative_orderbook",
    "rfq_indicative",
  ]),
  observedAt: time,
  feesIncluded: z.boolean(),
  gasUsd: analysisDecimalSchema.nullable(),
  conditions: z.array(z.string().max(200)).max(20),
  evidenceIds: z.array(z.string()).max(10),
});
export const analysisCandleSchema = z.object({
  timestamp: time,
  open: analysisDecimalSchema,
  high: analysisDecimalSchema.nullable(),
  low: analysisDecimalSchema.nullable(),
  close: analysisDecimalSchema,
  volume: analysisDecimalSchema.nullable(),
  complete: z.boolean(),
});
export const analysisSeriesSchema = z.object({
  kind: z.literal("series"),
  id: z.string().max(200),
  poolId: z.string().max(200).nullable(),
  provider: z.string().max(80),
  currency: z.string().max(100),
  basis: z.enum(["token_usd", "underlying_usd", "token_quote"]),
  semantics: z.enum([
    "trades_ohlcv",
    "sampled_dexscreener_execution_price",
    "sampled_rhj_token_reference",
    "underlying_total_return",
  ]),
  intervalSeconds: z.number().int().positive(),
  adjustmentVersion: z.string().max(80),
  coverage: analysisCoverageRangeSchema,
  candles: z.array(analysisCandleSchema).max(10000),
  evidenceIds: z.array(z.string()).max(10),
});
export type AnalysisSeries = z.infer<typeof analysisSeriesSchema>;
export const analysisDocumentSchema = z.object({
  kind: z.literal("document"),
  id: z.string().max(100),
  documentType: z.enum([
    "product_terms",
    "audit",
    "reserves",
    "fund_facts",
    "fund_holdings",
    "filing",
    "announcement",
    "repository",
    "sentiment",
    "allocation",
    "bridge",
    "governance",
    "market_snapshot",
  ]),
  title: z.string().max(240),
  url: analysisPublicUrlSchema,
  publisher: z.string().max(200),
  publishedAt: time.nullable(),
  retrievedAt: time,
  contentHash: digest,
  verifiedBinding: z.boolean(),
  excerpt: z.string().max(1200).nullable(),
  evidenceIds: z.array(z.string()).max(10),
});
export type AnalysisDocument = z.infer<typeof analysisDocumentSchema>;
export const analysisRelationSchema = z.object({
  kind: z.literal("relation"),
  from: addr,
  to: addr,
  relationship: z.string().max(80),
  codeHash: hash.nullable(),
  verified: z.boolean(),
  evidenceIds: z.array(z.string()).max(10),
});
export const analysisCorporateActionSchema = z.object({
  kind: z.literal("corporate_action"),
  id: z.string().max(200),
  type: z.string().max(100),
  rawType: z.string().max(100),
  status: z.string().max(100).nullable(),
  processDate: z.string().max(10).nullable(),
  deployments: z.array(z.object({ chainId: z.number().int(), contractAddress: addr })).max(40),
  details: z.array(z.object({ field: z.string().max(100), value: z.string().max(500) })).max(40),
  evidenceIds: z.array(z.string()).max(10),
});
export const analysisLaunchSchema = z.object({
  kind: z.literal("launch"),
  launchId: z.string().uuid().nullable(),
  visibility: z.enum(["workspace", "public"]),
  strategy: addr,
  feeSplitter: addr,
  beneficiaryVault: addr,
  strategyCodeHash: hash,
  poolId: hash.nullable(),
  receiptBlockNumber: analysisRawSchema,
  receiptBlockHash: hash,
  transactionHash: hash,
  supplyRaw: analysisRawSchema,
  feePips: z.number().int().nonnegative(),
  tickSpacing: z.number().int(),
  initialTick: z.number().int(),
  beneficiaryTokenId: analysisRawSchema.nullable(),
  feeSplits: z
    .array(
      z.object({
        recipient: addr,
        nativeBps: z.number().int().min(0).max(10000),
        tokenBps: z.number().int().min(0).max(10000),
        useCallback: z.boolean(),
      }),
    )
    .max(32),
  evidenceIds: z.array(z.string()).max(10),
});
export const analysisTradeSchema = z.object({
  kind: z.literal("trade"),
  id: z.string().max(200),
  poolId: z.string().max(200),
  timestamp: time,
  blockNumber: analysisRawSchema,
  blockHash: hash,
  transactionHash: hash,
  logIndex: z.number().int().nonnegative(),
  side: z.enum(["buy", "sell"]),
  initiator: addr.nullable().default(null),
  tokenQuantity: analysisDecimalSchema,
  quoteQuantity: analysisDecimalSchema,
  priceQuote: analysisDecimalSchema,
  quoteCurrency: addr,
  evidenceIds: z.array(z.string()).max(10),
});
export const analysisFundSchema = z.object({
  kind: z.literal("fund"),
  id: z.string().max(100),
  currency: z.string().regex(/^[A-Z]{3}$/),
  asOf: time,
  objective: safeText.nullable(),
  index: safeText.nullable(),
  expenseRatioPct: analysisDecimalSchema.nullable(),
  aum: analysisDecimalSchema.nullable(),
  nav: analysisDecimalSchema.nullable(),
  leverage: analysisDecimalSchema.nullable(),
  inverse: z.boolean().nullable(),
  completeHoldings: z.boolean(),
  holdings: z
    .array(
      z.object({
        identifier: z.string().max(100),
        name: z.string().max(200),
        weightPct: analysisDecimalSchema,
        sector: z.string().max(100).nullable(),
        geography: z.string().max(100).nullable(),
      }),
    )
    .max(2000),
  distributions: z
    .array(z.object({ date: z.iso.date(), amount: analysisDecimalSchema, currency: z.string().regex(/^[A-Z]{3}$/) }))
    .max(100),
  evidenceIds: z.array(z.string()).max(10),
});
export type AnalysisFund = z.infer<typeof analysisFundSchema>;
export const analysisRowSchema = z.discriminatedUnion("kind", [
  analysisHolderSchema,
  analysisEventSchema,
  analysisPoolSchema,
  analysisQuoteSchema,
  analysisSeriesSchema,
  analysisDocumentSchema,
  analysisRelationSchema,
  analysisCorporateActionSchema,
  analysisLaunchSchema,
  analysisTradeSchema,
  analysisFundSchema,
]);
export type AnalysisRow = z.infer<typeof analysisRowSchema>;
export const analysisSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  engineVersion: z.literal("1"),
  rulesVersion: z.literal("1"),
  configFingerprint: digest,
  target: analysisTargetSchema,
  historyDays: z.number().int(),
  status: analysisStatusSchema,
  anchor: analysisAnchorSchema.nullable(),
  createdAt: time,
  startedAt: time.nullable(),
  completedAt: time.nullable(),
  modules: z.array(analysisModuleProgressSchema).max(13),
  metrics: z.array(analysisMetricSchema).max(500),
  findings: z.array(analysisFindingSchema).max(100),
  evidence: z.array(analysisEvidenceSchema).max(1000),
  rows: z.array(analysisRowSchema).max(12000),
  coverage: analysisCoverageSchema,
  historyCoverage: z.array(analysisCoverageRangeSchema).max(100),
  sourceCutoff: z.object({ oldest: time.nullable(), newest: time.nullable() }),
  snapshotHash: digest,
});
export type AnalysisSnapshot = z.infer<typeof analysisSnapshotSchema>;
export const analysisHandleSchema = z.object({
  analysisId: z.string().uuid(),
  status: analysisStatusSchema,
  revision: z.number().int().positive().nullable(),
  reused: z.boolean(),
  cached: z.boolean(),
  reportUrl: z.string().regex(/^\/token-analysis\/reports\/[\da-f-]{36}$/),
  pollAfterMs: z.number().int().min(2000).max(10000),
});
export type AnalysisHandle = z.infer<typeof analysisHandleSchema>;
export const analysisSummarySchema = analysisHandleSchema.extend({
  kind: z.literal("token_analysis_summary"),
  schemaVersion: z.literal(1),
  target: analysisTargetSchema,
  createdAt: time,
  completedAt: time.nullable(),
  dataValidity: z.enum(["valid", "invalidated", "superseded"]),
  replacementAnalysisId: z.string().uuid().nullable(),
  anchor: analysisAnchorSchema.nullable(),
  coverage: analysisCoverageSchema,
  findings: z.array(analysisFindingSchema).max(8),
  headlineMetrics: z.array(analysisMetricSchema).max(12),
  modules: z.array(analysisModuleProgressSchema).max(13),
  sourceCutoff: z.object({ oldest: time.nullable(), newest: time.nullable() }),
  snapshotHash: digest.nullable(),
});
export type AnalysisSummary = z.infer<typeof analysisSummarySchema>;
export const tokenAnalysisArtifactSchema = analysisSummarySchema;
export const analysisReferenceSchema = z
  .object({ analysisId: z.string().uuid(), revision: z.number().int().positive().optional() })
  .strict();
const sectionBase = {
  analysisId: z.string().uuid(),
  revision: z.number().int().positive(),
  cursor: z.string().max(2048).optional(),
  limit: z.number().int().min(1).max(100).default(25),
};
export const analysisSectionRequestSchema = z.discriminatedUnion("section", [
  z
    .object({
      ...sectionBase,
      section: z.literal("overview"),
      previousAnalysisId: z.string().uuid().optional(),
      previousRevision: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      ...sectionBase,
      section: z.literal("markets"),
      view: z.enum(["prices", "series", "indicators", "pools", "depth"]).default("prices"),
      seriesId: z.string().max(200).optional(),
      poolId: z.string().max(200).optional(),
      rangeDays: z.number().int().min(1).max(365).optional(),
    })
    .strict(),
  z
    .object({
      ...sectionBase,
      section: z.literal("holders"),
      view: z.enum(["balances", "classes", "flows"]).default("balances"),
    })
    .strict(),
  z
    .object({
      ...sectionBase,
      section: z.literal("security"),
      view: z.enum(["findings", "permissions", "dependencies"]).default("findings"),
    })
    .strict(),
  z.object({ ...sectionBase, section: z.literal("tokenomics") }).strict(),
  z.object({ ...sectionBase, section: z.literal("underlying") }).strict(),
  z
    .object({
      ...sectionBase,
      section: z.literal("activity"),
      eventType: z.enum(analysisEventTypes).optional(),
      from: time.optional(),
      to: time.optional(),
    })
    .strict(),
  z.object({ ...sectionBase, section: z.literal("sources"), provider: z.string().max(80).optional() }).strict(),
]);
export type AnalysisSectionRequest = z.infer<typeof analysisSectionRequestSchema>;
export const analysisSectionPageSchema = z.object({
  analysisId: z.string().uuid(),
  revision: z.number().int().positive(),
  section: analysisSectionSchema,
  metrics: z.array(analysisMetricSchema).max(100),
  rows: z.array(analysisRowSchema).max(100),
  evidence: z.array(analysisEvidenceSchema).max(100),
  findings: z.array(analysisFindingSchema).max(100),
  nextCursor: z.string().nullable(),
  truncated: z.boolean(),
  coverage: analysisCoverageSchema,
  comparison: z
    .array(
      z.object({
        metricId: z.string(),
        previous: analysisMetricValueSchema.nullable(),
        current: analysisMetricValueSchema.nullable(),
        comparable: z.boolean(),
        reason: z.string().nullable(),
      }),
    )
    .max(100),
});
export type AnalysisSectionPage = z.infer<typeof analysisSectionPageSchema>;
export const analysisCapabilitySchema = z.object({
  provider: z.string().max(80),
  adapterVersion: z.string().max(40),
  chainId: z.literal(4663),
  feature: z.string().max(80),
  status: z.enum(["supported", "unsupported", "unknown", "misconfigured"]),
  documentationUrl: analysisPublicUrlSchema.nullable(),
  checkedAt: time.nullable(),
  expiresAt: time.nullable(),
  authentication: z.enum(["none", "operator_key", "operator_token"]),
  historyStart: time.nullable(),
  limitations: z.array(z.string().max(240)).max(12),
});
export type AnalysisCapability = z.infer<typeof analysisCapabilitySchema>;
