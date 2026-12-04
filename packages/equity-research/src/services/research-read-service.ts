import { createHash } from "node:crypto";
import type {
  EquityComparison,
  EquityEvent,
  EquityFiling,
  EquityFilingExcerpt,
  EquityFinancials,
  EquityOverview,
  EquityPeer,
  EquityPriceBundle,
  EquityScreen,
  EquityUniversePage,
  EquityUniverseQuery,
  ResearchEnvelope,
  ResearchEnvelopeMeta,
  ResearchSourceRef,
  ResearchWarning,
  SourcedMetric,
} from "@robinhood-agent/shared";
import { EquityResearchError } from "../domain/errors.js";
import { equityMetricApplicable, issuerApplicability, overviewKeyMetricKeys } from "../metrics/applicability.js";
import type { Clock } from "../ports/clock.js";
import type { EquityMarketDataReader, EquityResearchReadRepository, FilingListQuery } from "../ports/repositories.js";

function hashPayload(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function latestSourceAt(
  sources: readonly ResearchSourceRef[],
  additionalCutoffs: readonly (string | null)[] = [],
): string | null {
  return (
    [
      ...sources.map((source) => source.asOf ?? source.retrievedAt),
      ...additionalCutoffs.filter((value): value is string => value !== null),
    ]
      .sort()
      .at(-1) ?? null
  );
}

function universeCutoffs(data: EquityUniversePage): Array<string | null> {
  return data.items.flatMap((row) => [
    row.prices.underlyingReference.asOf,
    row.prices.tokenReference.asOf,
    row.prices.tokenMarket.asOf,
    row.marketCap.asOf,
    row.revenueGrowthTtm.asOf,
    row.operatingMargin.asOf,
    row.latestFiling?.acceptedAt ?? (row.latestFiling ? `${row.latestFiling.filedDate}T00:00:00.000Z` : null),
  ]);
}

function comparisonCoverage(data: EquityComparison): ResearchEnvelopeMeta["coverageTier"] {
  const priority: ResearchEnvelopeMeta["coverageTier"][] = [
    "unsupported",
    "market_only",
    "filings_only",
    "fund",
    "fundamentals_partial",
    "full",
  ];
  return priority.find((tier) => data.securities.some((security) => security.coverageTier === tier)) ?? "unsupported";
}

function universeCoverage(data: EquityUniversePage): ResearchEnvelopeMeta["coverageTier"] {
  const priority: ResearchEnvelopeMeta["coverageTier"][] = [
    "unsupported",
    "market_only",
    "filings_only",
    "fund",
    "fundamentals_partial",
    "full",
  ];
  return priority.find((tier) => data.items.some((row) => row.security.coverageTier === tier)) ?? "market_only";
}

function metaFor<T>(
  data: T,
  coverageTier: ResearchEnvelopeMeta["coverageTier"],
  sources: ResearchSourceRef[],
  warnings: ResearchWarning[],
  now: Date,
  additionalCutoffs: readonly (string | null)[] = [],
): ResearchEnvelopeMeta {
  const freshestSourceAt = latestSourceAt(sources, additionalCutoffs);
  const stale = freshestSourceAt ? now.getTime() - Date.parse(freshestSourceAt) > 24 * 3_600_000 : true;
  return {
    generatedAt: now.toISOString(),
    dataVersion: hashPayload(data),
    coverageTier,
    freshestSourceAt,
    stale,
    warnings: [
      ...warnings,
      ...(stale
        ? [{ code: "stale_source", message: "The freshest available research source is stale or unavailable." }]
        : []),
    ],
    sources,
  };
}

function deterministicSummary(input: {
  name: string;
  coverage: string;
  metrics: readonly SourcedMetric[];
  filings: readonly EquityFiling[];
}): string {
  const revenue = input.metrics.find((metric) => metric.key === "revenue")?.value;
  const operatingMargin = input.metrics.find((metric) => metric.key === "operating_margin")?.value;
  const latestFiling = input.filings[0];
  const facts = [
    `${input.name} has ${input.coverage.replaceAll("_", " ")} research coverage.`,
    revenue ? `Latest compatible revenue evidence totals ${revenue}.` : "Comparable revenue is currently unavailable.",
    operatingMargin
      ? `The calculated operating margin is ${operatingMargin}.`
      : "Operating margin is unavailable or not applicable.",
    latestFiling
      ? `The latest indexed SEC filing is ${latestFiling.form}, filed ${latestFiling.filedDate}.`
      : "No SEC filing metadata is indexed.",
  ];
  return facts.join(" ");
}

const COVERAGE_WARNING_MESSAGES: Readonly<Record<string, string>> = {
  fund_specific_model_required: "Issuer-level operating-company fundamentals are not applicable to this fund security.",
  private_or_unregistered: "This security is private or is not registered for standardized SEC coverage.",
  identity_unresolved: "Issuer identity has not passed the resolution threshold.",
  sec_registrant_unavailable: "A matching SEC registrant is not available for this security.",
  no_sec_filings: "No SEC filing metadata is available for this issuer.",
  standardized_facts_unavailable:
    "SEC filing metadata is available, but standardized Company Facts have not produced normalized financial observations.",
  specialized_issuer_partial: "Standardized fundamentals are partial for this specialized issuer.",
  insufficient_quarterly_history: "Fewer than four comparable standardized revenue quarters are available.",
  foreign_private_issuer: "Foreign-private-issuer reporting provides less comparable quarterly history.",
};

function coverageWarnings(reasons: readonly string[]): ResearchWarning[] {
  return reasons.map((code) => ({
    code,
    message: COVERAGE_WARNING_MESSAGES[code] ?? `Coverage is limited because ${code.replaceAll("_", " ")}.`,
  }));
}

function uniqueWarnings(warnings: readonly ResearchWarning[]): ResearchWarning[] {
  return [...new Map(warnings.map((warning) => [warning.code, warning])).values()];
}

const EMPTY_PRICES: EquityPriceBundle = {
  underlyingReference: { value: null, currency: "USD", asOf: null, source: "rhj" },
  tokenReference: { value: null, currency: "USD", asOf: null, source: "rhj" },
  tokenMarket: {
    value: null,
    quoteCurrency: null,
    asOf: null,
    source: "dexscreener",
    status: "unavailable",
    pairId: null,
    liquidityUsd: null,
    volume24hUsd: null,
    spreadToReferencePct: null,
  },
  valuationInput: {
    value: null,
    currency: null,
    asOf: null,
    sourceRef: null,
    reasonUnavailable: "market_data_unavailable",
  },
};

export class EquityResearchReadService {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(
    protected readonly repository: EquityResearchReadRepository,
    private readonly marketData: EquityMarketDataReader,
    private readonly clock: Clock,
    private readonly limits: { maxCompareSecurities: number; maxScreenResults: number } = {
      maxCompareSecurities: 4,
      maxScreenResults: 100,
    },
  ) {}

  /** Coalesces only concurrent reads. It is deliberately not a TTL cache: the
   * database/security data-version boundary remains the source of freshness,
   * while a burst of identical cold requests performs one local cache/SQL read. */
  private coalesce<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const current = this.inFlight.get(key) as Promise<T> | undefined;
    if (current) return current;
    const pending = operation().finally(() => {
      if (this.inFlight.get(key) === pending) this.inFlight.delete(key);
    });
    this.inFlight.set(key, pending);
    return pending;
  }

  private sourceRefs(securityId: string): Promise<ResearchSourceRef[]> {
    return this.coalesce(`sources:${securityId}`, () => this.repository.listSources(securityId));
  }

  async universe(query: EquityUniverseQuery): Promise<ResearchEnvelope<EquityUniversePage>> {
    const data = await this.coalesce(`universe:${hashPayload(query)}`, () => this.repository.listUniverse(query));
    const sources = await this.coalesce(
      `universe-sources:${hashPayload(data.items.map((row) => [row.security.id, row.security.dataUpdatedAt]))}`,
      () => this.repository.listSourcesForSecurities(data.items.map((row) => row.security.id)),
    );
    return { data, meta: metaFor(data, universeCoverage(data), sources, [], this.clock.now(), universeCutoffs(data)) };
  }

  async overview(
    reference: string,
    viewerId: string | null = null,
    trackPopularity = true,
  ): Promise<ResearchEnvelope<EquityOverview>> {
    const security = await this.coalesce(`security:${reference}`, () => this.repository.getSecurity(reference));
    if (!security) throw new EquityResearchError("security_not_found", "The requested research security was not found");
    if (trackPopularity) void this.repository.touchPopularity(security.id, viewerId).catch(() => undefined);
    // A detail render should not be able to occupy most of the web process's
    // PostgreSQL pool. Read in small waves: the coalescer still deduplicates
    // layout/page requests, while each security now uses at most two slots.
    const [metrics, incomeFinancials] = await Promise.all([
      this.coalesce(`metrics:${security.id}`, () => this.repository.listMetricsForSecurity(security)),
      this.coalesce(`financials:${security.id}:income:quarter:12`, () =>
        this.repository.listFinancialsForSecurity(security, {
          statement: "income",
          periodicity: "quarter",
          limit: 12,
        }),
      ),
    ]);
    const [cashFlowFinancials, filingPage] = await Promise.all([
      this.coalesce(`financials:${security.id}:cash_flow:quarter:12`, () =>
        this.repository.listFinancialsForSecurity(security, {
          statement: "cash_flow",
          periodicity: "quarter",
          limit: 12,
        }),
      ),
      this.coalesce(`filings:${security.id}:${hashPayload({ limit: 6 })}`, () =>
        this.repository.listFilings(security.id, { limit: 6 }),
      ),
    ]);
    const [events, baseSources] = await Promise.all([
      this.coalesce(`events:${security.id}:10`, () => this.repository.listEvents(security.id, 10)),
      this.sourceRefs(security.id),
    ]);
    let market = {
      prices: EMPTY_PRICES,
      sources: [] as ResearchSourceRef[],
      warnings: [
        { code: "market_data_unavailable", message: "Current market data is unavailable." },
      ] as ResearchWarning[],
    };
    try {
      market = await this.coalesce(`market:${security.id}:${security.dataUpdatedAt ?? "unversioned"}`, () =>
        this.marketData.getPriceBundle(security),
      );
    } catch {
      // Local cache failure degrades the market panel without hiding filings.
    }
    const sources = [...new Map([...baseSources, ...market.sources].map((source) => [source.id, source])).values()];
    const applicability = issuerApplicability({
      sic: security.issuer?.sic ?? null,
      filingRegime: security.issuer?.filingRegime ?? "unknown",
      securityType: security.securityType,
    });
    const metricsByKey = new Map(metrics.map((metric) => [metric.key, metric]));
    const unavailableKeyMetrics = overviewKeyMetricKeys.flatMap((key) => {
      if (!equityMetricApplicable(applicability, key)) return [];
      const metric = metricsByKey.get(key);
      return !metric || metric.value === null ? [metric?.label ?? key.replaceAll("_", " ")] : [];
    });
    const calculatedMetricUnavailable =
      ["full", "fundamentals_partial", "filings_only"].includes(security.coverageTier) &&
      (metrics.length === 0 || metrics.every((metric) => metric.value === null));
    const dataGaps = uniqueWarnings([
      ...market.warnings,
      ...(security.identityStatus !== "resolved"
        ? [{ code: "identity_unresolved", message: "Issuer identity has not passed the resolution threshold." }]
        : []),
      ...coverageWarnings(security.coverageReasons),
      ...(calculatedMetricUnavailable && !security.coverageReasons.includes("standardized_facts_unavailable")
        ? [{ code: "metrics_unavailable", message: "No normalized metrics have been calculated." }]
        : []),
      ...(!calculatedMetricUnavailable && unavailableKeyMetrics.length > 0
        ? [
            {
              code: "key_metrics_partial",
              message: `Compatible standardized inputs are unavailable for: ${unavailableKeyMetrics.join(", ")}.`,
            },
          ]
        : []),
    ]);
    const data: EquityOverview = {
      security,
      prices: market.prices,
      metrics,
      financialTrend: [
        ...(incomeFinancials?.observations ?? []),
        ...(cashFlowFinancials?.observations.filter((observation) => observation.metricKey === "free_cash_flow") ?? []),
      ],
      latestFilings: filingPage.items,
      recentEvents: events,
      deterministicSummary: deterministicSummary({
        name: security.displayName,
        coverage: security.coverageTier,
        metrics,
        filings: filingPage.items,
      }),
      dataGaps,
    };
    return { data, meta: metaFor(data, security.coverageTier, sources, dataGaps, this.clock.now()) };
  }

  async financials(
    reference: string,
    input: {
      statement: "income" | "balance" | "cash_flow" | "shares";
      periodicity: "quarter" | "annual";
      limit: number;
    },
  ): Promise<ResearchEnvelope<EquityFinancials>> {
    const security = await this.requireSecurity(reference);
    const data = await this.coalesce(
      `financials:${security.id}:${input.statement}:${input.periodicity}:${input.limit}`,
      () => this.repository.listFinancialsForSecurity(security, input),
    );
    if (!data) throw new EquityResearchError("data_not_ingested", "Financial observations have not been ingested");
    const sources = await this.sourceRefs(security.id);
    return { data, meta: metaFor(data, security.coverageTier, sources, [], this.clock.now()) };
  }

  async metrics(reference: string): Promise<ResearchEnvelope<SourcedMetric[]>> {
    const security = await this.requireSecurity(reference);
    const data = await this.coalesce(`metrics:${security.id}`, () => this.repository.listMetricsForSecurity(security));
    const sources = await this.sourceRefs(security.id);
    return { data, meta: metaFor(data, security.coverageTier, sources, [], this.clock.now()) };
  }

  async filings(
    reference: string,
    query: FilingListQuery,
  ): Promise<ResearchEnvelope<{ items: EquityFiling[]; nextCursor: string | null }>> {
    const security = await this.requireSecurity(reference);
    const data = await this.coalesce(`filings:${security.id}:${hashPayload(query)}`, () =>
      this.repository.listFilings(security.id, query),
    );
    const sources = await this.sourceRefs(security.id);
    return { data, meta: metaFor(data, security.coverageTier, sources, [], this.clock.now()) };
  }

  async filing(reference: string, accession: string) {
    const security = await this.requireSecurity(reference);
    const data = await this.coalesce(`filing:${security.id}:${accession}`, () =>
      this.repository.getFiling(security.id, accession),
    );
    if (!data) throw new EquityResearchError("data_not_ingested", "The requested filing is not indexed");
    const sources = await this.sourceRefs(security.id);
    const warnings =
      data.filing.contentState === "queued"
        ? [
            {
              code: "document_processing",
              message: "Filing metadata is available while document extraction completes.",
            },
          ]
        : [];
    return { data, meta: metaFor(data, security.coverageTier, sources, warnings, this.clock.now()) };
  }

  async events(reference: string, limit: number): Promise<ResearchEnvelope<EquityEvent[]>> {
    const security = await this.requireSecurity(reference);
    const data = await this.coalesce(`events:${security.id}:${limit}`, () =>
      this.repository.listEvents(security.id, limit),
    );
    const sources = await this.sourceRefs(security.id);
    return { data, meta: metaFor(data, security.coverageTier, sources, [], this.clock.now()) };
  }

  async peers(reference: string, limit: number): Promise<ResearchEnvelope<EquityPeer[]>> {
    const security = await this.requireSecurity(reference);
    const data = await this.coalesce(`peers:${security.id}:${limit}`, () =>
      this.repository.listPeers(security.id, limit),
    );
    const sources = await this.sourceRefs(security.id);
    return { data, meta: metaFor(data, security.coverageTier, sources, [], this.clock.now()) };
  }

  async compare(input: { securityIds: string[] }): Promise<ResearchEnvelope<EquityComparison>> {
    if (input.securityIds.length > this.limits.maxCompareSecurities) {
      throw new EquityResearchError(
        "coverage_unsupported",
        `Compare supports at most ${this.limits.maxCompareSecurities} securities in this deployment`,
      );
    }
    const data = await this.coalesce(`compare:${hashPayload(input)}`, () =>
      this.repository.compare({ securityIds: input.securityIds }),
    );
    const sources = (await Promise.all(data.securities.map((security) => this.sourceRefs(security.id)))).flat();
    return {
      data,
      meta: metaFor(
        data,
        comparisonCoverage(data),
        [...new Map(sources.map((source) => [source.id, source])).values()],
        [],
        this.clock.now(),
      ),
    };
  }

  async screen(input: EquityScreen): Promise<ResearchEnvelope<EquityUniversePage>> {
    const boundedInput = { ...input, limit: Math.min(input.limit, this.limits.maxScreenResults) };
    const data = await this.coalesce(`screen:${hashPayload(boundedInput)}`, () => this.repository.screen(boundedInput));
    const sources = await this.coalesce(
      `screen-sources:${hashPayload(data.items.map((row) => [row.security.id, row.security.dataUpdatedAt]))}`,
      () => this.repository.listSourcesForSecurities(data.items.map((row) => row.security.id)),
    );
    return { data, meta: metaFor(data, universeCoverage(data), sources, [], this.clock.now(), universeCutoffs(data)) };
  }

  async sources(reference: string): Promise<ResearchEnvelope<ResearchSourceRef[]>> {
    const security = await this.requireSecurity(reference);
    const data = await this.sourceRefs(security.id);
    return { data, meta: metaFor(data, security.coverageTier, data, [], this.clock.now()) };
  }

  async filingExcerpts(
    reference: string,
    input: { query?: string; chunkId?: string; filingId?: string; limit: number },
  ): Promise<ResearchEnvelope<EquityFilingExcerpt[]>> {
    if (!input.query && !input.chunkId) {
      throw new EquityResearchError("data_not_ingested", "A filing search query or stable chunk ID is required");
    }
    const security = await this.requireSecurity(reference);
    const data = await this.coalesce(`excerpts:${security.id}:${hashPayload(input)}`, () =>
      this.repository.searchFilingChunks({ securityId: security.id, ...input }),
    );
    const sources = await this.sourceRefs(security.id);
    return { data, meta: metaFor(data, security.coverageTier, sources, [], this.clock.now()) };
  }

  private async requireSecurity(reference: string) {
    const security = await this.coalesce(`security:${reference}`, () => this.repository.getSecurity(reference));
    if (!security) throw new EquityResearchError("security_not_found", "The requested research security was not found");
    return security;
  }
}
