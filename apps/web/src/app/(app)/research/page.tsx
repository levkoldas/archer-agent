import { Suspense } from "react";
import Link from "next/link";
import { equityUniverseQuerySchema } from "@robinhood-agent/shared";
import { createLogger } from "@robinhood-agent/logging";
import { SectionPage } from "@/components/section-page";
import {
  CoverageSummary,
  ResearchSearchForm,
  ResearchUniverse,
  SavedResearchRail,
} from "@/components/research/research-universe";
import { CreateResearchWatchlist } from "@/components/research/research-actions";
import { equityResearchReads, equityResearchRepository } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

const log = createLogger({ component: "research-page" });

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ResearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <SectionPage
      eyebrow="Research workspace"
      title="Equity Research"
      description="Issuer fundamentals, filings, valuation, screening, and source-grounded analysis for the Robinhood Stock Token universe."
    >
      <div className="flex flex-col gap-5">
        <nav aria-label="Equity Research tools" className="flex flex-wrap gap-2 text-xs">
          <Link
            prefetch={false}
            href="/research/screener"
            className="border-border/55 bg-card/40 hover:border-primary/45 rounded-lg border px-3 py-2"
          >
            Advanced screener
          </Link>
          <Link
            prefetch={false}
            href="/research/compare"
            className="border-border/55 bg-card/40 hover:border-primary/45 rounded-lg border px-3 py-2"
          >
            Compare securities
          </Link>
          <Link
            prefetch={false}
            href="/research/methodology"
            className="border-border/55 bg-card/40 hover:border-primary/45 rounded-lg border px-3 py-2"
          >
            Methodology &amp; sources
          </Link>
        </nav>
        {/* The universe query streams behind the shell; the search form and
            nav render immediately. */}
        <ResearchSearchFormBoundary searchParams={searchParams} />
        <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
          <ResearchContent searchParams={searchParams} />
        </Suspense>
      </div>
    </SectionPage>
  );
}

async function ResearchSearchFormBoundary({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return <ResearchSearchForm query={researchQueryFromParams(params)} />;
}

function researchQueryFromParams(params: Record<string, string | string[] | undefined>) {
  const requestedCoverage = first(params["coverage"]);
  const requestedSecurityType = first(params["securityType"]);
  const requestedSector = first(params["sector"]);
  const requestedProfitability = first(params["profitability"]);
  const requestedGrowth = first(params["growth"]);
  const requestedValuation = first(params["valuation"]);
  const requestedLiquidity = first(params["liquidity"]);
  const requestedFreshness = first(params["freshness"]);
  const requestedCursor = first(params["cursor"]);
  const candidate = {
    query: (first(params["query"]) ?? "").trim().slice(0, 120),
    ...(requestedCoverage ? { coverage: [requestedCoverage] } : {}),
    ...(requestedSecurityType ? { securityTypes: [requestedSecurityType] } : {}),
    ...(requestedSector ? { sectors: [requestedSector] } : {}),
    ...(requestedProfitability ? { profitability: requestedProfitability } : {}),
    ...(requestedGrowth ? { growth: requestedGrowth } : {}),
    ...(requestedValuation ? { valuation: requestedValuation } : {}),
    ...(requestedLiquidity ? { liquidity: requestedLiquidity } : {}),
    ...(requestedFreshness ? { freshness: requestedFreshness } : {}),
    ...(requestedCursor ? { cursor: requestedCursor } : {}),
    limit: 50,
  };
  const result = equityUniverseQuerySchema.safeParse(candidate);
  return result.success
    ? result.data
    : equityUniverseQuerySchema.parse({ query: candidate.query, limit: candidate.limit });
}

async function ResearchContent({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePageSession("/research");
  const params = await searchParams;
  const parsed = researchQueryFromParams(params);
  // Local reads run in parallel: the universe query is the critical path and
  // the two personal lists (watchlists/screens) are independent of it, so
  // each page load pays only the slowest read instead of their sum.
  const [universe, watchlists, screens] = await Promise.all([
    equityResearchReads.universe(parsed),
    equityResearchRepository.listWatchlists(session.user.id).catch((error: unknown) => {
      log.warn({ err: error, userId: session.user.id }, "research watchlists unavailable; rendering universe");
      return [];
    }),
    equityResearchRepository.listSavedScreens(session.user.id).catch((error: unknown) => {
      log.warn({ err: error, userId: session.user.id }, "research saved screens unavailable; rendering universe");
      return [];
    }),
  ]);
  return (
    <>
      <CoverageSummary coverage={universe.data.coverage} />
      <SavedResearchRail watchlists={watchlists} screens={screens} />
      <CreateResearchWatchlist />
      <ResearchUniverse page={universe.data} query={parsed} />
    </>
  );
}
