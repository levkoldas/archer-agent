import { z } from "zod";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { EquityFiling } from "@robinhood-agent/shared";
import type { SecClient, SecFetchResult } from "../providers/sec/client.js";
import {
  secCompanyFactsSchema,
  secFilingIndexSchema,
  secSubmissionsHistorySchema,
  secSubmissionsSchema,
  secTickerFileSchema,
  SEC_COMPANY_FACTS_SCHEMA_VERSION,
} from "../providers/sec/types.js";
import {
  secCompanyFactsUrl,
  secFilingDocumentUrl,
  secFilingIndexPageUrl,
  secFilingIndexUrl,
  secSubmissionsHistoryUrl,
  secSubmissionsUrl,
  secTickerExchangeUrl,
} from "../providers/sec/urls.js";
import {
  filingRegimeFromSubmissions,
  normalizeFilingColumns,
  normalizeRecentFilings,
} from "../providers/sec/submissions.js";
import { flattenCompanyFacts } from "../providers/sec/company-facts.js";
import { conceptAllowlist, CONCEPT_REGISTRY_VERSION } from "../xbrl/concept-registry.js";
import { parseFilingIndexPage } from "../providers/sec/filing-index.js";
import { secDocumentMimeAllowed } from "../providers/sec/filing-document.js";
import type {
  EquityIngestionRepository,
  FilingDocumentUpsert,
  FilingUpsert,
  ProviderSyncState,
  SecTickerRow,
} from "../ports/repositories.js";
import type { Clock } from "../ports/clock.js";
import type { ResearchLogger } from "../ports/logger.js";
import { extractFilingSections, FILING_EXTRACTOR_VERSION, sectionSanitizedFilingText } from "../filings/extract.js";
import { chunkFilingSections, FILING_CHUNKER_VERSION } from "../filings/chunk.js";
import { FILING_SANITIZER_VERSION } from "../filings/sanitize.js";
import { NORMALIZER_VERSION, normalizeFinancialFacts } from "./normalization-service.js";
import type { ResearchObjectStore } from "../ports/object-store.js";
import { issuerApplicability } from "../metrics/applicability.js";
import { EquityResearchError } from "../domain/errors.js";
import { normalizeCik } from "../identity/normalizers.js";

type IngestionServiceOptions = {
  maxDocumentBytes: number;
  documentStorage: "database" | "object_store";
  hotSyncMinutes: number;
  warmSyncHours: number;
  coldSyncHours: number;
  backfillYears: number;
};

export const FILING_EXTRACTION_VERSION = `${FILING_SANITIZER_VERSION}:${FILING_EXTRACTOR_VERSION}`;
export const FILING_DOCUMENT_PROCESSING_VERSION = `${FILING_EXTRACTION_VERSION}:${FILING_CHUNKER_VERSION}`;
export const COMPANY_FACTS_SYNC_VERSION = `${SEC_COMPANY_FACTS_SCHEMA_VERSION}:${CONCEPT_REGISTRY_VERSION}`;
export const EMPTY_COMPANY_FACTS_SYNC_VERSION = `${COMPANY_FACTS_SYNC_VERSION}:empty`;

const SUBMISSIONS_HISTORY_VERSION = "2";
const historyCursorSchema = z.object({
  version: z.literal(SUBMISSIONS_HISTORY_VERSION),
  pending: z.array(z.string()),
});

type HistoryShardResult =
  | { filings: FilingUpsert[]; state: ProviderSyncState }
  | { filename: string; retryAt: Date | null };

const filingManifestSchema = z.object({
  version: z.literal(1),
  identity: z.string(),
  index: z.object({ etag: z.string().nullable(), lastModified: z.string().nullable() }),
  page: z.object({ etag: z.string().nullable(), lastModified: z.string().nullable() }),
  documents: z
    .array(
      z.object({
        sequence: z.number().int().nonnegative(),
        filename: z.string().regex(/^[A-Za-z0-9_.-]+$/),
        documentType: z.string().nullable(),
        description: z.string().nullable(),
        byteSize: z.number().nonnegative().nullable(),
      }),
    )
    .max(5000),
});

function conditional(state: { etag: string | null; lastModified: string | null } | null): {
  etag?: string;
  lastModified?: string;
} {
  return {
    ...(state?.etag ? { etag: state.etag } : {}),
    ...(state?.lastModified ? { lastModified: state.lastModified } : {}),
  };
}

function successState(input: {
  previous: ProviderSyncState | null;
  provider: string;
  resourceType: string;
  entityId: string;
  result: {
    status: "ok" | "not_modified";
    etag: string | null;
    lastModified: string | null;
    contentHash?: string;
    retrievedAt: Date;
  };
  changed: boolean;
  nextDueAt: Date;
  cursor?: string | null;
}): ProviderSyncState {
  return {
    provider: input.provider,
    resourceType: input.resourceType,
    entityId: input.entityId,
    etag:
      input.result.status === "not_modified" ? (input.result.etag ?? input.previous?.etag ?? null) : input.result.etag,
    lastModified:
      input.result.status === "not_modified"
        ? (input.result.lastModified ?? input.previous?.lastModified ?? null)
        : input.result.lastModified,
    contentHash: input.result.contentHash ?? input.previous?.contentHash ?? null,
    cursor: input.cursor === undefined ? (input.previous?.cursor ?? null) : input.cursor,
    lastAttemptAt: input.result.retrievedAt,
    lastSuccessAt: input.result.retrievedAt,
    lastChangeAt: input.changed ? input.result.retrievedAt : (input.previous?.lastChangeAt ?? null),
    nextDueAt: input.nextDueAt,
    consecutiveFailures: 0,
    lastErrorCategory: null,
  };
}

function decodeHistoryCursor(cursor: string | null | undefined): string[] | null {
  if (!cursor) return null;
  try {
    const result = historyCursorSchema.safeParse(JSON.parse(cursor));
    return result.success ? result.data.pending : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export class EquityIngestionService {
  constructor(
    private readonly repository: EquityIngestionRepository,
    private readonly sec: SecClient,
    private readonly clock: Clock,
    private readonly logger: ResearchLogger,
    private readonly options: IngestionServiceOptions,
    private readonly objectStore: ResearchObjectStore | null = null,
  ) {
    if (options.documentStorage === "object_store" && !objectStore) {
      throw new Error("Equity Research object_store mode requires a configured ResearchObjectStore adapter");
    }
  }

  private async syncSubmissionHistoryFiles(
    issuerId: string,
    cik: string,
    filenames: readonly string[],
  ): Promise<HistoryShardResult[]> {
    const processFilename = async (filename: string): Promise<HistoryShardResult | undefined> => {
      const entityId = `${issuerId}:${filename}`;
      const historyState = await this.repository.getSyncState("sec", "submissions_history", entityId);
      if (historyState?.cursor === SUBMISSIONS_HISTORY_VERSION && historyState.lastSuccessAt) return undefined;
      const now = this.clock.now().getTime();
      if (historyState?.lastErrorCategory) {
        if (!["provider_unavailable", "rate_limited"].includes(historyState.lastErrorCategory)) {
          return { filename, retryAt: null };
        }
        if (historyState.nextDueAt && historyState.nextDueAt.getTime() > now) {
          return { filename, retryAt: historyState.nextDueAt };
        }
      }
      let history: Extract<SecFetchResult<z.infer<typeof secSubmissionsHistorySchema>>, { status: "ok" }>;
      try {
        if (!filename.startsWith(`CIK${cik}-submissions-`)) {
          throw new EquityResearchError("provider_response_invalid", "SEC history filename did not match the issuer CIK");
        }
        const response = await this.sec.getJson(secSubmissionsHistoryUrl(filename), secSubmissionsHistorySchema);
        if (response.status === "not_modified") {
          throw new EquityResearchError("provider_response_invalid", "SEC history representation unavailable");
        }
        history = response;
      } catch (error) {
        if (!(error instanceof EquityResearchError)) throw error;
        const retryable = error.code === "provider_unavailable" || error.code === "rate_limited";
        const nextDueAt = new Date(this.clock.now().getTime() + (retryable ? 6 * 3_600_000 : 365 * 86_400_000));
        await this.repository.saveSyncFailure({
          provider: "sec",
          resourceType: "submissions_history",
          entityId,
          errorCategory: error.code,
          nextDueAt,
        });
        this.logger.warn(
          { err: error, issuerId, historyFile: filename, retryable },
          "SEC submissions history shard unavailable; current filings will still persist",
        );
        return { filename, retryAt: retryable ? nextDueAt : null };
      }
      return {
        filings: normalizeFilingColumns(issuerId, cik, history.data),
        state: successState({
          previous: historyState,
          provider: "sec",
          resourceType: "submissions_history",
          entityId,
          result: history,
          changed: historyState?.contentHash !== history.contentHash,
          nextDueAt: new Date(this.clock.now().getTime() + 365 * 86_400_000),
          cursor: SUBMISSIONS_HISTORY_VERSION,
        }),
      };
    };
    const unique = [...new Set(filenames)];
    const results = new Array<HistoryShardResult | undefined>(unique.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(6, unique.length) }, async () => {
      while (cursor < unique.length) {
        const index = cursor++;
        results[index] = await processFilename(unique[index]!);
      }
    });
    const settled = await Promise.allSettled(workers);
    for (const result of settled) if (result.status === "rejected") throw result.reason;
    return results.filter((result): result is HistoryShardResult => result !== undefined);
  }

  async syncSecTickerIndex(): Promise<{ changed: boolean; rows: number }> {
    const key = "company-tickers-exchange";
    const state = await this.repository.getSyncState("sec", "ticker_index", key);
    let result = await this.sec.getJson(secTickerExchangeUrl(), secTickerFileSchema, conditional(state));
    if (
      result.status === "not_modified" &&
      (!state?.contentHash || !(await this.repository.hasRetainedSecData("ticker_index", key, state.contentHash)))
    ) {
      result = await this.sec.getJson(secTickerExchangeUrl(), secTickerFileSchema);
      if (result.status === "not_modified")
        throw new EquityResearchError("provider_response_invalid", "SEC retained representation unavailable");
    }
    const nextDueAt = new Date(this.clock.now().getTime() + 7 * 86_400_000);
    if (result.status === "not_modified") {
      await this.repository.saveSyncSuccess(
        successState({
          previous: state,
          provider: "sec",
          resourceType: "ticker_index",
          entityId: key,
          result,
          changed: false,
          nextDueAt,
        }),
      );
      return { changed: false, rows: 0 };
    }
    const fieldIndex = new Map(result.data.fields.map((field, index) => [field.toLowerCase(), index]));
    for (const field of ["cik", "name", "ticker"]) {
      if (!fieldIndex.has(field)) {
        throw new EquityResearchError("provider_response_invalid", `SEC ticker index is missing its ${field} field`);
      }
    }
    const value = (row: Array<string | number | null>, name: string) => row[fieldIndex.get(name) ?? -1];
    const rows: SecTickerRow[] = result.data.data.flatMap((row) => {
      const cik = String(value(row, "cik"));
      const name = value(row, "name");
      const ticker = value(row, "ticker");
      const exchange = value(row, "exchange");
      if (!/^\d{1,10}$/.test(cik) || typeof name !== "string" || typeof ticker !== "string") return [];
      const normalizedName = name.trim();
      const normalizedTicker = ticker.trim().toUpperCase();
      if (!normalizedName || !normalizedTicker) return [];
      return [{
        cik: normalizeCik(cik),
        name: normalizedName,
        ticker: normalizedTicker,
        exchange: typeof exchange === "string" ? exchange.trim() || null : null,
        sourceHash: result.contentHash,
      }];
    });
    if (rows.length === 0) throw new EquityResearchError("provider_response_invalid", "SEC ticker index contained no valid rows");
    const count = await this.repository.upsertSecTickerRows(rows);
    await this.repository.saveSyncSuccess(
      successState({
        previous: state,
        provider: "sec",
        resourceType: "ticker_index",
        entityId: key,
        result,
        changed: state?.contentHash !== result.contentHash,
        nextDueAt,
      }),
    );
    return { changed: state?.contentHash !== result.contentHash, rows: count };
  }

  async syncSubmissions(issuerId: string): Promise<{ changedAccessions: string[]; filingIds: string[] }> {
    const target = await this.repository.getIssuerSyncTarget(issuerId);
    if (!target) return { changedAccessions: [], filingIds: [] };
    const state = await this.repository.getSyncState("sec", "submissions", issuerId);
    const historyCursor = decodeHistoryCursor(state?.cursor);
    const url = secSubmissionsUrl(target.cik);
    const headers = historyCursor === null ? {} : conditional(state);
    let result = await this.sec.getJson(url, secSubmissionsSchema, headers);
    if (result.status === "not_modified") {
      if (!headers.etag && !headers.lastModified) {
        throw new EquityResearchError("provider_response_invalid", "SEC submissions representation unavailable");
      }
      if (!state?.contentHash || !(await this.repository.hasRetainedSecData("submissions", issuerId, state.contentHash))) {
        result = await this.sec.getJson(url, secSubmissionsSchema);
        if (result.status === "not_modified") {
          throw new EquityResearchError("provider_response_invalid", "SEC submissions representation unavailable");
        }
      }
    }
    const cadenceMs =
      target.syncClass === "hot"
        ? this.options.hotSyncMinutes * 60_000
        : (target.syncClass === "cold" ? this.options.coldSyncHours : this.options.warmSyncHours) * 3_600_000;
    let nextDueAt = new Date(this.clock.now().getTime() + cadenceMs);
    let recentFilings: FilingUpsert[] = [];
    let historyFilenames = historyCursor ?? [];
    if (result.status === "ok") {
      if (normalizeCik(result.data.cik) !== target.cik) {
        throw new EquityResearchError("provider_response_invalid", "SEC submissions CIK did not match the requested issuer");
      }
      await this.repository.updateIssuerFromSec({
        issuerId,
        legalName: result.data.name,
        entityType: result.data.entityType ?? null,
        sic: result.data.sic ?? null,
        sicDescription: result.data.sicDescription ?? null,
        fiscalYearEnd: result.data.fiscalYearEnd ?? null,
        stateOfIncorporation: result.data.stateOfIncorporation ?? null,
        filingRegime: filingRegimeFromSubmissions(result.data),
        sourcePayloadHash: result.contentHash,
        syncedAt: result.retrievedAt,
      });
      recentFilings = normalizeRecentFilings(issuerId, result.data);
      const cutoff = new Date(Date.UTC(this.clock.now().getUTCFullYear() - this.options.backfillYears, 0, 1));
      historyFilenames = (result.data.filings.files ?? []).flatMap((file) => {
        const filingTo = new Date(`${file.filingTo}T00:00:00.000Z`);
        return Number.isFinite(filingTo.getTime()) && filingTo >= cutoff ? [file.name] : [];
      });
    }
    const history = await this.syncSubmissionHistoryFiles(issuerId, target.cik, historyFilenames);
    const filings = new Map(recentFilings.map((filing) => [filing.accessionNumber, filing]));
    const failedFilenames: string[] = [];
    const completedShards: ProviderSyncState[] = [];
    for (const shard of history) {
      if ("filename" in shard) {
        failedFilenames.push(shard.filename);
        if (shard.retryAt && shard.retryAt < nextDueAt) nextDueAt = shard.retryAt;
      } else {
        for (const filing of shard.filings) {
          if (!filings.has(filing.accessionNumber)) filings.set(filing.accessionNumber, filing);
        }
        completedShards.push(shard.state);
      }
    }
    const persisted = await this.repository.upsertFilings([...filings.values()]);
    if (result.status === "ok" || persisted.filingIds.length > 0) await this.repository.recomputeCoverage(issuerId);
    // A shard is only skippable after its filings and durable outbox rows have been committed.
    for (const shard of completedShards) await this.repository.saveSyncSuccess(shard);
    await this.repository.saveSyncSuccess(
      successState({
        previous: state,
        provider: "sec",
        resourceType: "submissions",
        entityId: issuerId,
        result,
        changed: (result.status === "ok" && state?.contentHash !== result.contentHash) || persisted.changedAccessions.length > 0,
        nextDueAt,
        cursor: JSON.stringify({ version: SUBMISSIONS_HISTORY_VERSION, pending: failedFilenames }),
      }),
    );
    return persisted;
  }

  async syncCompanyFacts(issuerId: string): Promise<{ facts: number; changed: boolean; contentHash: string | null }> {
    const target = await this.repository.getIssuerSyncTarget(issuerId);
    if (!target) return { facts: 0, changed: false, contentHash: null };
    const state = await this.repository.getSyncState("sec", "company_facts", issuerId);
    const cursor =
      state?.cursor === COMPANY_FACTS_SYNC_VERSION || state?.cursor === EMPTY_COMPANY_FACTS_SYNC_VERSION
        ? state.cursor
        : null;
    const headers = cursor ? conditional(state) : {};
    let result = await this.sec.getJson(
      secCompanyFactsUrl(target.cik),
      secCompanyFactsSchema,
      headers,
      { preserveNumericKeys: ["val"] },
    );
    if (
      result.status === "not_modified" &&
      ((!headers.etag && !headers.lastModified) ||
        !state?.contentHash ||
        (cursor !== EMPTY_COMPANY_FACTS_SYNC_VERSION &&
          !(await this.repository.hasRetainedSecData("company_facts", issuerId, state.contentHash))))
    ) {
      result = await this.sec.getJson(
        secCompanyFactsUrl(target.cik),
        secCompanyFactsSchema,
        {},
        { preserveNumericKeys: ["val"] },
      );
      if (result.status === "not_modified")
        throw new EquityResearchError("provider_response_invalid", "SEC company facts representation unavailable");
    }
    const nextDueAt = new Date(this.clock.now().getTime() + 7 * 86_400_000);
    if (result.status === "ok" && normalizeCik(result.data.cik) !== target.cik) {
      throw new EquityResearchError("provider_response_invalid", "SEC Company Facts CIK did not match the requested issuer");
    }
    const contentHash = result.status === "ok" ? result.contentHash : state?.contentHash;
    if (!contentHash) {
      throw new EquityResearchError("provider_response_invalid", "SEC company facts representation unavailable");
    }
    const changed = !cursor || state?.contentHash !== contentHash;
    const facts =
      result.status === "ok" &&
      (changed ||
        (cursor !== EMPTY_COMPANY_FACTS_SYNC_VERSION &&
          !(await this.repository.hasRetainedSecData("company_facts", issuerId, contentHash))))
        ? flattenCompanyFacts(issuerId, result.data, conceptAllowlist, contentHash)
        : null;
    const sync = successState({
      previous: state,
      provider: "sec",
      resourceType: "company_facts",
      entityId: issuerId,
      result,
      changed,
      nextDueAt,
      cursor: facts === null ? cursor : facts.length === 0 ? EMPTY_COMPANY_FACTS_SYNC_VERSION : COMPANY_FACTS_SYNC_VERSION,
    });
    const factCount = await this.repository.saveCompanyFactsSync(state, { ...sync, contentHash }, facts);
    return factCount === null
      ? { facts: 0, changed: false, contentHash: null }
      : { facts: factCount, changed, contentHash };
  }

  async normalizeStoredCompanyFacts(
    issuerId: string,
    sourcePayloadHash: string,
  ): Promise<
    | { observations: number; diagnostics: number; normalized: true; normalizedAt: string }
    | { observations: 0; diagnostics: 0; normalized: false }
  > {
    const syncState = await this.repository.getSyncState("sec", "company_facts", issuerId);
    if (syncState?.contentHash !== sourcePayloadHash) return { observations: 0, diagnostics: 0, normalized: false };
    const target = await this.repository.getIssuerSyncTarget(issuerId);
    if (!target) return { observations: 0, diagnostics: 0, normalized: false };
    const facts = await this.repository.listXbrlFacts(issuerId, sourcePayloadHash);
    if (facts.length === 0 && syncState.cursor !== EMPTY_COMPANY_FACTS_SYNC_VERSION) {
      return { observations: 0, diagnostics: 0, normalized: false };
    }
    const profile = issuerApplicability({
      sic: target.sic,
      filingRegime: target.filingRegime,
      securityType: target.filingRegime === "fund" ? "fund" : "common_stock",
    });
    const normalized = normalizeFinancialFacts(issuerId, facts, profile, target.fiscalYearEnd);
    const persisted = await this.repository.replaceFinancialObservations(
      target,
      NORMALIZER_VERSION,
      sourcePayloadHash,
      normalized.observations,
      normalized.diagnostics,
    );
    if (!persisted) return { observations: 0, diagnostics: 0, normalized: false };
    await this.repository.recomputeCoverage(issuerId);
    return { ...persisted, normalized: true };
  }

  async fetchFilingDocuments(
    filingId: string,
  ): Promise<{ documents: string[]; skipped: boolean; retryAfterSeconds?: number }> {
    const target = await this.repository.getFilingIngestionTarget(filingId);
    if (!target) return { documents: [], skipped: true };
    try {
      const documents = await this.fetchDocumentsForTarget(filingId, target);
      return { documents, skipped: false };
    } catch (error) {
      if (!(error instanceof EquityResearchError) || error.code !== "data_not_ingested") throw error;
      const acceptedAt = target.filing.acceptedAt ?? `${target.filing.filedDate}T00:00:00.000Z`;
      const ageMs = this.clock.now().getTime() - Date.parse(acceptedAt);
      if (!Number.isFinite(ageMs) || ageMs < -3_600_000 || ageMs > 24 * 3_600_000) throw error;
      this.logger.info(
        { filingId, accession: target.filing.accessionNumber, ageMs },
        "new SEC filing is still propagating through Archives",
      );
      return { documents: [], skipped: true, retryAfterSeconds: 15 * 60 };
    }
  }

  private async fetchDocumentsForTarget(
    filingId: string,
    target: { cik: string; filing: EquityFiling; primaryDocument: string | null },
  ): Promise<string[]> {
    const identity = JSON.stringify([
      target.cik,
      target.filing.accessionNumber,
      target.primaryDocument,
      "filing-index-v1",
    ]);
    const stored = filingManifestSchema.safeParse(await this.repository.getFilingManifest(filingId));
    const manifest = stored.success && stored.data.identity === identity ? stored.data : null;
    const indexUrl = secFilingIndexUrl(target.cik, target.filing.accessionNumber);
    const pageUrl = secFilingIndexPageUrl(target.cik, target.filing.accessionNumber);
    const maxPageBytes = Math.min(this.options.maxDocumentBytes, 2_000_000);
    let index = await this.sec.getJson(indexUrl, secFilingIndexSchema, conditional(manifest?.index ?? null));
    let indexPage = await this.sec.getBytes(pageUrl, conditional(manifest?.page ?? null), maxPageBytes);
    let available: z.infer<typeof filingManifestSchema>["documents"];
    if (manifest && index.status === "not_modified" && indexPage.status === "not_modified") {
      available = manifest.documents;
    } else {
      // A changed half of the index requires both representations. Recover a
      // missing retained representation with exactly one unconditional read.
      if (index.status === "not_modified") index = await this.sec.getJson(indexUrl, secFilingIndexSchema);
      if (indexPage.status === "not_modified") indexPage = await this.sec.getBytes(pageUrl, {}, maxPageBytes);
      if (index.status !== "ok" || indexPage.status !== "ok")
        throw new EquityResearchError("provider_response_invalid", "SEC index representation is unavailable");
      if (!secDocumentMimeAllowed(indexPage.contentType, "index.html"))
        throw new EquityResearchError(
          "provider_response_invalid",
          "SEC filing index page had an unsupported MIME type",
        );
      available = parseFilingIndexPage(index.data, new TextDecoder().decode(indexPage.bytes), target.primaryDocument);
    }
    await this.repository.saveFilingManifest(
      filingId,
      filingManifestSchema.parse({
        version: 1,
        identity,
        documents: available,
        index: {
          etag: index.etag ?? (index.status === "not_modified" ? manifest?.index.etag ?? null : null),
          lastModified: index.lastModified ?? (index.status === "not_modified" ? manifest?.index.lastModified ?? null : null),
        },
        page: {
          etag: indexPage.etag ?? (indexPage.status === "not_modified" ? manifest?.page.etag ?? null : null),
          lastModified: indexPage.lastModified ?? (indexPage.status === "not_modified" ? manifest?.page.lastModified ?? null : null),
        },
      }),
    );
    const primary =
      available.find((document) => document.sequence === 0) ??
      available.find((document) => document.filename === target.primaryDocument) ??
      available.find(
        (document) => document.documentType === target.filing.form || document.documentType === target.filing.baseForm,
      ) ??
      available[0];
    if (!primary)
      throw new EquityResearchError("provider_response_invalid", "SEC filing index contained no supported documents");
    const selected = available.filter(
      (document) => document.filename === primary.filename || /^EX-?99(?:\.|$)/i.test(document.documentType ?? ""),
    );
    const rows: FilingDocumentUpsert[] = [];
    const retainedIds: string[] = [];
    for (const document of selected) {
      if (document.byteSize !== null && document.byteSize > this.options.maxDocumentBytes) {
        rows.push({
          filingId,
          ...document,
          sourceUrl: secFilingDocumentUrl(target.cik, target.filing.accessionNumber, document.filename).toString(),
          contentHash: null,
          storageKey: null,
          compressedText: null,
          mimeType: null,
          extractionStatus: "too_large" as const,
          extractionVersion: null,
          extractionError: "document_too_large",
          retrievedAt: this.clock.now(),
        });
        continue;
      }
      const url = secFilingDocumentUrl(target.cik, target.filing.accessionNumber, document.filename);
      const retained = await this.repository.findRetainedFilingDocument(filingId, url.toString());
      if (retained && (await this.retainedBytes(retained))) {
        if (
          retained.extractionStatus !== "available" ||
          retained.extractionVersion !== FILING_DOCUMENT_PROCESSING_VERSION ||
          !retained.sanitizedText
        )
          retainedIds.push(retained.id);
        continue;
      }
      const response = await this.sec.getBytes(url, {}, this.options.maxDocumentBytes);
      if (response.status !== "ok")
        throw new EquityResearchError("provider_response_invalid", "SEC document representation is unavailable");
      if (!secDocumentMimeAllowed(response.contentType, document.filename)) {
        rows.push({
          filingId,
          ...document,
          sourceUrl: url.toString(),
          contentHash: response.contentHash,
          storageKey: null,
          compressedText: null,
          mimeType: response.contentType,
          extractionStatus: "unsupported" as const,
          extractionVersion: null,
          extractionError: "unsupported_mime_type",
          retrievedAt: response.retrievedAt,
        });
        continue;
      }
      let storageKey: string | null = null;
      let compressedText: string | null = null;
      if (this.options.documentStorage === "object_store" && this.objectStore) {
        storageKey = `equity-research/sec/${target.cik}/${target.filing.accessionNumber}/${response.contentHash}/${document.filename}`;
        await this.objectStore.put(storageKey, response.bytes, response.contentType ?? "text/plain");
      } else {
        compressedText = gzipSync(response.bytes).toString("base64");
      }
      rows.push({
        filingId,
        ...document,
        sourceUrl: url.toString(),
        contentHash: response.contentHash,
        storageKey,
        compressedText,
        mimeType: response.contentType,
        extractionStatus: "pending" as const,
        extractionVersion: null,
        extractionError: null,
        retrievedAt: response.retrievedAt,
      });
    }
    if (rows.length === 0) return retainedIds;
    return [...retainedIds, ...(await this.repository.upsertFilingDocuments(rows))];
  }

  private async retainedBytes(target: {
    contentHash: string | null;
    compressedText: string | null;
    storageKey: string | null;
  }): Promise<Uint8Array | null> {
    if (!target.contentHash) return null;
    let bytes: Uint8Array | null = null;
    if (target.compressedText) {
      try {
        bytes = gunzipSync(Buffer.from(target.compressedText, "base64"), { maxOutputLength: this.options.maxDocumentBytes });
      } catch (error) {
        if (
          error instanceof Error && "code" in error &&
          (error.code === "Z_DATA_ERROR" || error.code === "Z_BUF_ERROR" || error.code === "ERR_BUFFER_TOO_LARGE")
        ) return null;
        throw error;
      }
    } else if (target.storageKey && this.objectStore) {
      bytes = await this.objectStore.get(target.storageKey);
    }
    return bytes && bytes.byteLength <= this.options.maxDocumentBytes &&
      createHash("sha256").update(bytes).digest("hex") === target.contentHash ? bytes : null;
  }

  async extractDocument(documentId: string): Promise<{ chunks: number; status: string; form: string | null }> {
    const target = await this.repository.getFilingDocumentForExtraction(documentId);
    if (!target) return { chunks: 0, status: "not_found", form: null };
    const bytes = await this.retainedBytes(target);
    if (
      target.extractionStatus === "available" &&
      target.extractionVersion === FILING_DOCUMENT_PROCESSING_VERSION &&
      target.sanitizedText &&
      bytes
    )
      return { chunks: 0, status: "available", form: target.form };
    const raw = bytes ? new TextDecoder().decode(bytes) : null;
    if (!raw) {
      await this.repository.updateDocumentExtraction({
        documentId,
        status: "failed",
        version: FILING_EXTRACTION_VERSION,
        error: "document_body_missing",
        sanitizedText: null,
      });
      return { chunks: 0, status: "failed", form: target.form };
    }
    let sanitizedText: string;
    try {
      sanitizedText = extractFilingSections(raw).text;
    } catch (error) {
      this.logger.error({ err: error, documentId }, "SEC document extraction failed");
      await this.repository.updateDocumentExtraction({
        documentId,
        status: "failed",
        version: FILING_EXTRACTION_VERSION,
        error: "extraction_failed",
        sanitizedText: null,
      });
      return { chunks: 0, status: "failed", form: target.form };
    }
    await this.repository.updateDocumentExtraction({
      documentId,
      status: "pending",
      version: FILING_EXTRACTION_VERSION,
      error: null,
      sanitizedText,
    });
    return { chunks: 0, status: "extracted", form: target.form };
  }

  async indexDocument(documentId: string): Promise<{ chunks: number; status: string; form: string | null }> {
    const target = await this.repository.getFilingDocumentForExtraction(documentId);
    if (!target) return { chunks: 0, status: "not_found", form: null };
    if (!target.sanitizedText) {
      await this.repository.updateDocumentExtraction({
        documentId,
        status: "failed",
        version: FILING_DOCUMENT_PROCESSING_VERSION,
        error: "sanitized_text_missing",
        sanitizedText: null,
      });
      return { chunks: 0, status: "failed", form: target.form };
    }
    const chunks = chunkFilingSections(sectionSanitizedFilingText(target.sanitizedText));
    if (chunks.length > 5_000) {
      await this.repository.updateDocumentExtraction({
        documentId,
        status: "too_large",
        version: FILING_DOCUMENT_PROCESSING_VERSION,
        error: "document_chunk_limit_exceeded",
        sanitizedText: null,
      });
      return { chunks: 0, status: "too_large", form: target.form };
    }
    await this.repository.replaceDocumentChunks(
      documentId,
      chunks.map((chunk) => ({
        documentId,
        issuerId: target.issuerId,
        ordinal: chunk.ordinal,
        headingPath: chunk.headingPath,
        characterStart: chunk.characterStart,
        characterEnd: chunk.characterEnd,
        normalizedText: chunk.normalizedText,
        sourceAnchor: { documentId, characterStart: chunk.characterStart, characterEnd: chunk.characterEnd },
        chunkerVersion: FILING_CHUNKER_VERSION,
      })),
    );
    await this.repository.updateDocumentExtraction({
      documentId,
      status: "available",
      version: FILING_DOCUMENT_PROCESSING_VERSION,
      error: null,
      sanitizedText: target.sanitizedText,
    });
    return { chunks: chunks.length, status: "available", form: target.form };
  }

  async pruneExpiredDocumentContent(before: Date, limit: number): Promise<{ pruned: number; objectsDeleted: number }> {
    const result = await this.repository.pruneDocumentContent(before, limit);
    if (!this.objectStore || result.storageKeys.length === 0) {
      return { pruned: result.pruned, objectsDeleted: 0 };
    }
    // Deletes are idempotent. Database keys remain as durable cleanup markers
    // until every object in this batch has been removed successfully, so any
    // failed delete rejects the batch and keeps the markers in place.
    const objectStore = this.objectStore;
    const deletions = await Promise.allSettled(result.storageKeys.map((storageKey) => objectStore.delete(storageKey)));
    const failedDelete = deletions.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failedDelete) throw failedDelete.reason;
    const objectsDeleted = await this.repository.clearPrunedDocumentStorageKeys(result.storageKeys);
    return { pruned: result.pruned, objectsDeleted };
  }
}

export function filingNeedsCompanyFacts(filing: EquityFiling): boolean {
  return ["10-K", "10-Q", "20-F", "40-F"].includes(filing.baseForm);
}

export function inputDataHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
