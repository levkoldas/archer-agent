import { createHash } from "node:crypto";
import {
  equityBriefInputSchema,
  equityBriefSectionSchema,
  type EquityBrief,
  type EquityBriefInput,
  type EquitySecuritySummary,
  type ResearchSourceRef,
  type SourcedMetric,
} from "@robinhood-agent/shared";
import type {
  EquityMarketDataReader,
  EquityResearchReadRepository,
  EquityUserRepository,
} from "../ports/repositories.js";
import { EquityResearchError } from "../domain/errors.js";
import type { ResearchTelemetry } from "../ports/telemetry.js";
import { silentResearchTelemetry } from "../ports/telemetry.js";

export { equityBriefInputSchema } from "@robinhood-agent/shared";
export type { EquityBriefInput } from "@robinhood-agent/shared";

type BriefSection = EquityBrief["sections"][number];

const briefEvidenceSchema = equityBriefInputSchema.omit({ inputDataHash: true });
const EPOCH = new Date(0).toISOString();
const RESEARCH_STATE_PREFIX = "derived-research-state:";

function latestEvidenceTime(sources: readonly ResearchSourceRef[], baseline: string = EPOCH): string {
  return sources.reduce((latest, source) => {
    const time = source.asOf ?? source.retrievedAt;
    return Date.parse(time) > Date.parse(latest) ? time : latest;
  }, baseline);
}

function sectionsFor(input: EquityBriefInput): BriefSection[] {
  const metric = (key: string) => input.metrics.find((entry) => entry.key === key);
  const sourceIds = (values: Array<SourcedMetric | undefined>) => [
    ...new Set(values.flatMap((value) => value?.sourceIds ?? [])),
  ];
  const revenue = metric("revenue");
  const margin = metric("operating_margin");
  const debt = metric("debt_to_equity");
  const marketCap = metric("market_cap");
  const recentEvents = input.recentEvents.slice(0, 4);
  const eventSources = [...new Set(recentEvents.flatMap((event) => event.sourceIds))];
  const derivedSourceId = input.sources.find((source) => source.id.startsWith(RESEARCH_STATE_PREFIX))?.id;
  const fallbackSources = derivedSourceId ? [derivedSourceId] : [];
  const withFallback = (values: readonly string[]): string[] =>
    values.length > 0 ? [...new Set(values)].slice(0, 30) : fallbackSources;
  const marketSources = input.sources
    .filter((source) =>
      source.id === input.quoteBundle.valuationInput.sourceRef ||
      (source.provider === "rhj" && source.asOf === input.quoteBundle.underlyingReference.asOf) ||
      (source.provider === "dexscreener" && source.asOf === input.quoteBundle.tokenMarket.asOf),
    )
    .map((source) => source.id);
  const marketSourceIds = new Set(marketSources);
  const dexSources = input.sources
    .filter((source) => source.provider === "dexscreener" && marketSourceIds.has(source.id))
    .map((source) => source.id);
  const displayedSources = input.sources.slice(0, 9);
  return equityBriefSectionSchema.array().parse([
    {
      heading: "Snapshot",
      text: `${input.security.displayName} is covered as ${input.security.coverageTier.replaceAll("_", " ")}. The current RHJ underlying/reference value is ${input.quoteBundle.underlyingReference.value ?? "unavailable"}; the separately sourced DEX token-market value is ${input.quoteBundle.tokenMarket.value ?? "unavailable"}.`,
      sourceIds: withFallback([...fallbackSources, ...marketSources]),
    },
    {
      heading: "Business/issuer context",
      text: input.security.issuer
        ? `${input.security.issuer.legalName} is associated with SEC CIK ${input.security.issuer.cik ?? "unavailable"} and SIC ${input.security.issuer.sic ?? "unavailable"}.`
        : "A high-confidence public issuer association is unavailable.",
      sourceIds: withFallback(
        input.sources.filter((source) => source.id.startsWith("identity-resolution:")).map((source) => source.id),
      ),
    },
    {
      heading: "Financial trend",
      text: `TTM/latest compatible revenue is ${revenue?.value ?? "unavailable"}; operating margin is ${margin?.value ?? "unavailable"}. Values may be reported or deterministically derived as identified in provenance.`,
      sourceIds: withFallback(sourceIds([revenue, margin])),
    },
    {
      heading: "Balance-sheet/liquidity view",
      text: `Debt to equity is ${debt?.value ?? "unavailable"}. Token-market liquidity is ${input.quoteBundle.tokenMarket.liquidityUsd ?? "unavailable"} USD and is not issuer balance-sheet liquidity.`,
      sourceIds: withFallback([...sourceIds([debt]), ...dexSources]),
    },
    {
      heading: "Valuation context",
      text: `Current defensible market capitalization is ${marketCap?.value ?? "unavailable"}. Token FDV and token supply are never used for issuer valuation.`,
      sourceIds: withFallback(sourceIds([marketCap])),
    },
    {
      heading: "Recent filings and catalysts",
      text:
        recentEvents.length > 0
          ? recentEvents
              .map((event) => `${event.title.slice(0, 1_000)}${event.occurredAt ? ` (${event.occurredAt.slice(0, 10)})` : ""}`)
              .join("; ")
          : "No recent indexed filing events are available.",
      sourceIds: withFallback(eventSources),
    },
    {
      heading: "Risks/data gaps",
      text: `Coverage is ${input.security.coverageTier.replaceAll("_", " ")}. Missing, stale, specialized-issuer, share-class, ADR-ratio, and currency limitations remain unavailable rather than being rendered as zero.`,
      sourceIds: fallbackSources,
    },
    {
      heading: "Sources",
      text: displayedSources
        .map((source) => `${source.id}: ${source.label} (${(source.asOf ?? source.retrievedAt).slice(0, 10)})`)
        .join("; "),
      sourceIds: displayedSources.map((source) => source.id),
    },
  ]);
}

export class EquityBriefContextService {
  constructor(
    private readonly reads: EquityResearchReadRepository,
    private readonly users: EquityUserRepository,
    private readonly marketData: EquityMarketDataReader,
    private readonly telemetry: ResearchTelemetry = silentResearchTelemetry,
  ) {}

  async buildInput(reference: string): Promise<EquityBriefInput> {
    const security = await this.reads.getSecurity(reference);
    if (!security) throw new EquityResearchError("security_not_found", "The requested research security was not found");
    return this.buildInputForSecurity(security);
  }

  private async buildInputForSecurity(security: EquitySecuritySummary): Promise<EquityBriefInput> {
    const [metrics, incomeFinancials, cashFlowFinancials, events, excerpts, sources, market] = await Promise.all([
      // The security is already resolved here; the *ForSecurity variants skip
      // re-running the heavy securitySql resolution per call.
      this.reads.listMetricsForSecurity(security),
      this.reads.listFinancialsForSecurity(security, { statement: "income", periodicity: "quarter", limit: 12 }),
      this.reads.listFinancialsForSecurity(security, { statement: "cash_flow", periodicity: "quarter", limit: 12 }),
      this.reads.listEvents(security.id, 12),
      this.reads.searchFilingChunks({ securityId: security.id, query: "business results risk liquidity", limit: 8 }),
      this.reads.listSources(security.id),
      this.marketData.getPriceBundle(security),
    ]);
    const knownSourceIds = new Set([...sources, ...market.sources].map((source) => source.id));
    const excerptSources: ResearchSourceRef[] = excerpts.flatMap((excerpt) => {
      if (knownSourceIds.has(excerpt.sourceId)) return [];
      knownSourceIds.add(excerpt.sourceId);
      return [
        {
          id: excerpt.sourceId,
          provider: "sec",
          label: `Indexed SEC filing evidence ${excerpt.sourceId.replace(/^sec-filing:/, "")}`,
          retrievedAt: security.dataUpdatedAt ?? EPOCH,
        },
      ];
    });
    // The financial read limits periods, not rows; a quarter can contribute
    // several observations. Keep the most recent supported rows across both statements.
    const financialTrend = [
      ...(incomeFinancials?.observations ?? []),
      ...(cashFlowFinancials?.observations.filter((observation) => observation.metricKey === "free_cash_flow") ?? []),
    ]
      .filter((observation) =>
        observation.sourceIds.length > 0 && observation.sourceIds.every((id) => knownSourceIds.has(id)),
      )
      .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd) || a.metricKey.localeCompare(b.metricKey))
      .slice(0, 40);
    const marketSourceIds = new Set(market.sources.map((source) => source.id));
    const referencedIds = new Set([
      ...metrics.flatMap((metric) => [
        ...metric.sourceIds,
        ...(metric.inputs ?? []).flatMap((input) =>
          input.conversion ? [...input.sourceIds, input.conversion.sourceId] : input.sourceIds,
        ),
      ]),
      ...financialTrend.flatMap((observation) => observation.sourceIds),
      ...events.flatMap((event) => event.sourceIds),
      ...excerpts.map((excerpt) => excerpt.sourceId),
    ]);
    const upstreamSources = [...new Map(
      [...sources, ...market.sources, ...excerptSources].map((source) => [source.id, source]),
    ).values()]
      .sort((a, b) =>
        Number(marketSourceIds.has(b.id)) - Number(marketSourceIds.has(a.id)) ||
        Number(referencedIds.has(b.id)) - Number(referencedIds.has(a.id)) ||
        a.id.localeCompare(b.id),
      )
      .slice(0, 199);
    const includedIds = new Set(upstreamSources.map((source) => source.id));
    const hasSources = (ids: readonly string[]) => ids.length > 0 && ids.every((id) => includedIds.has(id));
    const dataCutoff = latestEvidenceTime(upstreamSources, security.dataUpdatedAt ?? EPOCH);
    const derivedSource: ResearchSourceRef = {
      id: `${RESEARCH_STATE_PREFIX}${security.id}:${security.dataUpdatedAt ?? "unversioned"}`,
      provider: "derived",
      label: "Local identity, coverage, and evidence availability (not issuer financial evidence)",
      retrievedAt: dataCutoff,
    };
    const evidence = briefEvidenceSchema.parse({
      security,
      quoteBundle: market.prices,
      financialTrend: financialTrend.filter((observation) => hasSources(observation.sourceIds)),
      metrics: metrics.filter((metric) =>
        (metric.value === null || hasSources(metric.sourceIds)) &&
        metric.sourceIds.every((id) => includedIds.has(id)) &&
        (metric.inputs ?? []).every((input) =>
          input.sourceIds.every((id) => includedIds.has(id)) &&
          (!input.conversion || includedIds.has(input.conversion.sourceId)),
        ),
      ),
      recentEvents: events.filter((event) => hasSources(event.sourceIds)),
      filingExcerpts: excerpts.filter((excerpt) => includedIds.has(excerpt.sourceId)),
      sources: [...upstreamSources, derivedSource],
      dataCutoff,
    });
    return { ...evidence, inputDataHash: createHash("sha256").update(JSON.stringify(evidence)).digest("hex") };
  }

  async deterministicBrief(userId: string, reference: string): Promise<EquityBrief> {
    const promptVersion = "deterministic-v4-eight-sections";
    const input = await this.buildInput(reference);
    const cached = await this.users.findBrief(userId, input.security.id, input.inputDataHash, promptVersion);
    if (cached) {
      await this.telemetry
        .increment("equity_research_brief_total", { status: cached.brief.status, cache_hit: "true" })
        .catch(() => undefined);
      return cached.brief;
    }
    const { brief } = await this.users.createBrief({
      userId,
      securityId: input.security.id,
      inputDataHash: input.inputDataHash,
      promptVersion,
      kind: "deterministic",
      dataCutoff: new Date(input.dataCutoff),
      modelProvider: null,
      modelAlias: null,
      modelId: null,
      inputBundle: null,
      sections: sectionsFor(input),
      status: "available",
    });
    await this.telemetry
      .increment("equity_research_brief_total", { status: "available", cache_hit: "false" })
      .catch(() => undefined);
    return brief;
  }

  async queueGeneratedBrief(input: {
    userId: string;
    reference: string;
    provider: string;
    modelAlias: string;
    modelId: string;
    authorizeEnqueue?: () => Promise<void>;
    enqueue: (briefId: string, generationId: string) => Promise<void>;
  }): Promise<EquityBrief> {
    const context = await this.buildInput(input.reference);
    const modelConfigVersion = createHash("sha256")
      .update(JSON.stringify([input.provider, input.modelAlias, input.modelId]))
      .digest("hex")
      .slice(0, 16);
    const promptVersion = `generated-brief-v4-eight-sections-inline-sources:${modelConfigVersion}`;
    const cacheKey = [input.userId, context.security.id, context.inputDataHash, promptVersion] as const;
    let stored = await this.users.findBrief(...cacheKey);
    const cacheHit = stored !== null;
    let restarted = false;
    if (!stored) {
      await input.authorizeEnqueue?.();
      stored = await this.users.createBrief({
        userId: input.userId,
        securityId: context.security.id,
        inputDataHash: context.inputDataHash,
        promptVersion,
        kind: "generated",
        dataCutoff: new Date(context.dataCutoff),
        modelProvider: input.provider,
        modelAlias: input.modelAlias,
        modelId: input.modelId,
        inputBundle: context,
        sections: [],
        status: "queued",
      });
    } else if (stored.brief.status === "failed") {
      if (!stored.brief.id) throw new Error("Stored equity research brief has no id");
      await input.authorizeEnqueue?.();
      const retried = await this.users.restartBriefGeneration(input.userId, stored.brief.id, stored.generationId);
      restarted = retried !== null;
      stored = retried ?? await this.users.findBrief(...cacheKey);
      if (!stored) throw new Error("Equity research brief disappeared while requesting a retry");
    }
    const { brief, generationId } = stored;
    if (brief.status === "queued") {
      if (!brief.id) throw new Error("Stored equity research brief has no id");
      // An enqueue error can be ambiguous: leave the durable generation
      // queued so the same id can be published again without starting twice.
      await input.enqueue(brief.id, generationId);
    }
    await this.telemetry
      .increment("equity_research_brief_total", {
        status: brief.status,
        cache_hit: String(cacheHit),
        ...(restarted ? { retry: "true" } : {}),
      })
      .catch(() => undefined);
    return brief;
  }
}
