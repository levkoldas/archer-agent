import type {
  EquityBrief,
  EquityBriefInput,
  EquityCompareInput,
  EquityComparison,
  EquityEvent,
  EquityFiling,
  EquityFilingDocument,
  EquityFilingExcerpt,
  EquityFinancialObservation,
  EquityFinancials,
  EquityMetricKey,
  EquityPeer,
  EquityPriceBundle,
  EquityScreen,
  EquitySecuritySummary,
  EquityUniversePage,
  EquityUniverseQuery,
  ResearchSourceRef,
  ResearchWarning,
  SourcedMetric,
} from "@robinhood-agent/shared";
import type { IdentityCandidate, IdentityResolution, IdentitySubject } from "../identity/resolver.js";
import type { IdentityOverride } from "../identity/overrides.js";
import type { NormalizationDiagnostic } from "../xbrl/diagnostics.js";

export type TokenIdentitySubject = IdentitySubject & {
  linkId: string;
  issuerId: string | null;
  tokenSymbol: string;
  tokenName: string;
  currentMultiplier: string | null;
};

export type PersistedIdentityResolution = {
  status: IdentityResolution["status"];
  securityId: string | null;
};

export type SecTickerRow = {
  cik: string;
  name: string;
  ticker: string;
  exchange: string | null;
  sourceHash: string;
};

export type ProviderSyncState = {
  provider: string;
  resourceType: string;
  entityId: string;
  etag: string | null;
  lastModified: string | null;
  contentHash: string | null;
  cursor: string | null;
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastChangeAt: Date | null;
  nextDueAt: Date | null;
  consecutiveFailures: number;
  lastErrorCategory: string | null;
};

export type IssuerSyncTarget = {
  issuerId: string;
  cik: string;
  securityIds: string[];
  sic: string | null;
  fiscalYearEnd: string | null;
  filingRegime: "domestic" | "foreign_private" | "fund" | "private" | "unknown";
  syncClass: "hot" | "warm" | "cold";
  coverageTier: "full" | "fundamentals_partial" | "filings_only" | "fund" | "market_only" | "unsupported";
  dueAt: Date | null;
};

export type FilingUpsert = {
  issuerId: string;
  accessionNumber: string;
  displayAccession: string;
  form: string;
  baseForm: string;
  amendment: boolean;
  filedDate: string;
  reportDate: string | null;
  acceptedAt: string | null;
  primaryDocument: string | null;
  fileNumber: string | null;
  filmNumber: string | null;
  items: string[];
  inlineXbrl: boolean;
  sourceUrl: string;
  archivePath: string;
  metadataHash: string;
  category: "fundamentals" | "material_event" | "proxy" | "insider" | "fund" | "other";
};

export type FilingDocumentUpsert = {
  filingId: string;
  sequence: number;
  filename: string;
  documentType: string | null;
  description: string | null;
  sourceUrl: string;
  byteSize: number | null;
  mimeType: string | null;
  contentHash: string | null;
  storageKey: string | null;
  compressedText: string | null;
  extractionStatus: "pending" | "available" | "failed" | "too_large" | "unsupported";
  extractionVersion: string | null;
  extractionError: string | null;
  retrievedAt: Date | null;
};

export type XbrlFactUpsert = {
  issuerId: string;
  taxonomy: string;
  concept: string;
  value: string;
  unit: string;
  periodStart: string | null;
  periodEnd: string;
  instant: boolean;
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  form: string | null;
  frame: string | null;
  accessionNumber: string | null;
  filedDate: string | null;
  sourcePayloadHash: string;
  segment: Record<string, unknown> | null;
  qualityFlags: string[];
};

export type FinancialObservationUpsert = Omit<EquityFinancialObservation, "id" | "restated"> & {
  issuerId: string;
  normalizerVersion: string;
  current: boolean;
};

export type MetricSnapshotUpsert = {
  securityId: string;
  issuerId: string | null;
  asOf: Date;
  prices: EquityPriceBundle;
  sharesValue: string | null;
  sharesSourceId: string | null;
  sharesAsOf: string | null;
  marketCap: string | null;
  enterpriseValue: string | null;
  metrics: Partial<Record<EquityMetricKey, string | null>>;
  metricDetails: Partial<Record<EquityMetricKey, SourcedMetric>>;
  warnings: ResearchWarning[];
  sourceRefs: ResearchSourceRef[];
  fxValue: string | null;
  fxSourceId: string | null;
  calculatorVersion: string;
};

export type DocumentChunkUpsert = {
  documentId: string;
  issuerId: string;
  ordinal: number;
  headingPath: string[];
  characterStart: number;
  characterEnd: number;
  normalizedText: string;
  sourceAnchor: Record<string, unknown>;
  chunkerVersion: string;
};

export type IngestionOutboxRow = {
  id: string;
  eventType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  attemptCount: number;
};

export interface EquityIdentityRepository {
  ensureTokenLinksFromRegistry(): Promise<{ created: number; updated: number }>;
  listTokenIdentitySubjects(statuses: readonly string[], limit: number): Promise<TokenIdentitySubject[]>;
  getTokenIdentitySubject(linkId: string): Promise<TokenIdentitySubject | null>;
  getTokenIdentitySubjects(linkIds: readonly string[]): Promise<TokenIdentitySubject[]>;
  listPersistedIdentityCandidates(subject: TokenIdentitySubject): Promise<IdentityCandidate[]>;
  listSecIdentityCandidates(subject: TokenIdentitySubject): Promise<IdentityCandidate[]>;
  listPersistedIdentityCandidatesForLinks(linkIds: readonly string[]): Promise<Map<string, IdentityCandidate[]>>;
  listSecIdentityCandidatesForSubjects(subjects: readonly TokenIdentitySubject[]): Promise<Map<string, IdentityCandidate[]>>;
  listIdentityOverrides(): Promise<IdentityOverride[]>;
  saveIdentityResolution(linkId: string, resolution: IdentityResolution, actor: string): Promise<string | null>;
  saveIdentityResolutions(
    rows: readonly { linkId: string; resolution: IdentityResolution; actor: string }[],
  ): Promise<PersistedIdentityResolution[]>;
  upsertSecTickerRows(rows: readonly SecTickerRow[]): Promise<number>;
}

export interface EquityIngestionRepository {
  upsertSecTickerRows(rows: readonly SecTickerRow[]): Promise<number>;
  getSyncState(provider: string, resourceType: string, entityId: string): Promise<ProviderSyncState | null>;
  saveSyncSuccess(input: ProviderSyncState): Promise<void>;
  saveSyncFailure(input: {
    provider: string;
    resourceType: string;
    entityId: string;
    errorCategory: string;
    nextDueAt: Date;
    cursor?: string;
  }): Promise<void>;
  listDueIssuerSyncTargets(now: Date, limit: number): Promise<IssuerSyncTarget[]>;
  listDueCompanyFactsIssuerIds(now: Date, limit: number, syncVersion: string): Promise<string[]>;
  listNormalizationRepairTargets(
    normalizerVersion: string,
    limit: number,
  ): Promise<
    Array<{
      issuerId: string;
      sourcePayloadHash: string;
    }>
  >;
  listFilingContentRepairs(
    processingVersion: string,
    limit: number,
  ): Promise<{
    filingIds: string[];
    extractDocumentIds: string[];
    indexDocumentIds: string[];
  }>;
  listMetricRebuildSecurityIds(snapshotDate: string, calculatorVersion: string, limit: number): Promise<string[]>;
  getIssuerSyncTarget(issuerId: string): Promise<IssuerSyncTarget | null>;
  updateIssuerFromSec(input: {
    issuerId: string;
    legalName: string;
    entityType: string | null;
    sic: string | null;
    sicDescription: string | null;
    fiscalYearEnd: string | null;
    stateOfIncorporation: string | null;
    filingRegime: "domestic" | "foreign_private" | "fund" | "private" | "unknown";
    sourcePayloadHash: string;
    syncedAt: Date;
  }): Promise<void>;
  upsertFilings(rows: readonly FilingUpsert[]): Promise<{ filingIds: string[]; changedAccessions: string[] }>;
  getFilingById(filingId: string): Promise<EquityFiling | null>;
  isFilingContentEligible(filingId: string): Promise<boolean>;
  getFilingIngestionTarget(filingId: string): Promise<{
    filing: EquityFiling;
    issuerId: string;
    cik: string;
    primaryDocument: string | null;
  } | null>;
  markFilingFetchFailure(filingId: string, state: "failed" | "too_large"): Promise<void>;
  hasRetainedSecData(resource: "ticker_index" | "submissions" | "company_facts", entityId: string, hash: string): Promise<boolean>;
  getFilingManifest(filingId: string): Promise<unknown>;
  saveFilingManifest(filingId: string, manifest: unknown): Promise<void>;
  findRetainedFilingDocument(filingId: string, sourceUrl: string): Promise<Awaited<ReturnType<EquityIngestionRepository["getFilingDocumentForExtraction"]>>>;
  upsertFilingDocuments(rows: readonly FilingDocumentUpsert[]): Promise<string[]>;
  getFilingDocumentForExtraction(documentId: string): Promise<{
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
  } | null>;
  replaceDocumentChunks(documentId: string, rows: readonly DocumentChunkUpsert[]): Promise<void>;
  updateDocumentExtraction(input: {
    documentId: string;
    status: FilingDocumentUpsert["extractionStatus"];
    version: string;
    error: string | null;
    sanitizedText: string | null;
  }): Promise<void>;
  saveCompanyFactsSync(
    previous: ProviderSyncState | null,
    state: ProviderSyncState & { contentHash: string },
    rows: readonly XbrlFactUpsert[] | null,
  ): Promise<number | null>;
  listXbrlFacts(issuerId: string, sourcePayloadHash: string): Promise<XbrlFactUpsert[]>;
  pruneSupersededXbrlFacts(keepPayloadVersions: number, limit: number): Promise<number>;
  replaceFinancialObservations(
    target: IssuerSyncTarget,
    normalizerVersion: string,
    sourcePayloadHash: string,
    rows: readonly FinancialObservationUpsert[],
    diagnostics: readonly NormalizationDiagnostic[],
  ): Promise<{ observations: number; diagnostics: number; normalizedAt: string } | null>;
  listIssuerObservations(issuerId: string): Promise<EquityFinancialObservation[]>;
  upsertMetricSnapshot(snapshot: MetricSnapshotUpsert): Promise<void>;
  recomputeCoverage(issuerId: string): Promise<void>;
  listOutbox(limit: number): Promise<IngestionOutboxRow[]>;
  markOutboxProcessed(id: string): Promise<void>;
  markOutboxFailed(id: string, error: string): Promise<void>;
  pruneDocumentContent(before: Date, limit: number): Promise<{ pruned: number; storageKeys: string[] }>;
  clearPrunedDocumentStorageKeys(storageKeys: readonly string[]): Promise<number>;
  reconcileWatchlistPopularity(): Promise<number>;
  upsertFxRates(
    baseCurrency: string,
    asOf: string,
    rates: Readonly<Record<string, string>>,
    sourceHash: string,
  ): Promise<number>;
  getFxConversion(
    fromCurrency: string,
    toCurrency: string,
    maxAgeDays: number,
  ): Promise<{
    factor: string;
    asOf: string;
    source: ResearchSourceRef;
  } | null>;
}

export type FilingListQuery = {
  forms?: string[];
  category?: "fundamentals" | "material_event" | "proxy" | "insider" | "fund" | "other";
  year?: number;
  query?: string;
  cursor?: string;
  limit: number;
};

export interface EquityResearchReadRepository {
  listUniverse(query: EquityUniverseQuery): Promise<EquityUniversePage>;
  getSecurity(reference: string): Promise<EquitySecuritySummary | null>;
  listMetrics(securityId: string): Promise<SourcedMetric[]>;
  listMetricsForSecurity(security: EquitySecuritySummary): Promise<SourcedMetric[]>;
  listFinancials(input: {
    securityId: string;
    statement: "income" | "balance" | "cash_flow" | "shares";
    periodicity: "quarter" | "annual";
    limit: number;
  }): Promise<EquityFinancials | null>;
  listFinancialsForSecurity(
    security: EquitySecuritySummary,
    input: {
      statement: "income" | "balance" | "cash_flow" | "shares";
      periodicity: "quarter" | "annual";
      limit: number;
    },
  ): Promise<EquityFinancials | null>;
  listFilings(
    securityId: string,
    query: FilingListQuery,
  ): Promise<{ items: EquityFiling[]; nextCursor: string | null }>;
  getFiling(
    securityId: string,
    accession: string,
  ): Promise<{
    filing: EquityFiling;
    documents: EquityFilingDocument[];
  } | null>;
  listEvents(securityId: string, limit: number): Promise<EquityEvent[]>;
  listPeers(securityId: string, limit: number): Promise<EquityPeer[]>;
  listSources(securityId: string): Promise<ResearchSourceRef[]>;
  listSourcesForSecurities(securityIds: string[]): Promise<ResearchSourceRef[]>;
  screen(screen: EquityScreen): Promise<EquityUniversePage>;
  compare(input: EquityCompareInput): Promise<EquityComparison>;
  touchPopularity(securityId: string, userId: string | null): Promise<void>;
  searchFilingChunks(input: {
    securityId: string;
    query?: string;
    chunkId?: string;
    filingId?: string;
    limit: number;
  }): Promise<EquityFilingExcerpt[]>;
}

export type StoredEquityBrief = { brief: EquityBrief; generationId: string };

export interface EquityUserRepository {
  listWatchlists(userId: string): Promise<Array<{ id: string; name: string; itemCount: number; updatedAt: string }>>;
  getWatchlist(
    userId: string,
    id: string,
  ): Promise<{
    id: string;
    name: string;
    items: EquitySecuritySummary[];
    updatedAt: string;
  } | null>;
  createWatchlist(userId: string, name: string): Promise<{ id: string; name: string }>;
  renameWatchlist(userId: string, id: string, name: string): Promise<boolean>;
  deleteWatchlist(userId: string, id: string): Promise<boolean>;
  setWatchlistItem(userId: string, watchlistId: string, securityId: string, present: boolean): Promise<boolean>;
  listSavedScreens(
    userId: string,
  ): Promise<Array<{ id: string; name: string; screen: EquityScreen; updatedAt: string }>>;
  saveScreen(userId: string, input: { id?: string; name: string; screen: EquityScreen }): Promise<{ id: string }>;
  deleteSavedScreen(userId: string, id: string): Promise<boolean>;
  listNotes(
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
  >;
  saveNote(
    userId: string,
    input: {
      id?: string;
      securityId: string;
      title: string;
      body: string;
      sourceIds: string[];
      chunkIds: string[];
    },
  ): Promise<{ id: string }>;
  deleteNote(userId: string, id: string): Promise<boolean>;
  findBrief(
    userId: string,
    securityId: string,
    inputDataHash: string,
    promptVersion: string,
  ): Promise<StoredEquityBrief | null>;
  createBrief(input: {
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
  }): Promise<StoredEquityBrief>;
  restartBriefGeneration(userId: string, briefId: string, generationId: string): Promise<StoredEquityBrief | null>;
  getBrief(userId: string, briefId: string): Promise<EquityBrief | null>;
  claimBriefGeneration(
    briefId: string,
    generationId: string,
  ): Promise<{ brief: EquityBrief; inputBundle: EquityBriefInput | null; claimedAt: Date } | null>;
  finishBriefGeneration(
    input: { briefId: string; generationId: string; claimedAt: Date } & (
      | { status: "available"; sections: EquityBrief["sections"] }
      | { status: "failed"; failureCode: string }
    ),
  ): Promise<boolean>;
  listPendingBriefGenerations(
    before: Date,
    limit: number,
  ): Promise<Array<{ briefId: string; generationId: string; claimedAt: Date }>>;
}

export interface EquityMarketDataReader {
  getPriceBundle(security: EquitySecuritySummary): Promise<{
    prices: EquityPriceBundle;
    sources: ResearchSourceRef[];
    warnings: ResearchWarning[];
  }>;
}

export type EquityResearchRepository = EquityIdentityRepository &
  EquityIngestionRepository &
  EquityResearchReadRepository &
  EquityUserRepository;

