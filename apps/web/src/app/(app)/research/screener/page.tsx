import { Suspense } from "react";
import { getEnv } from "@robinhood-agent/config";
import { equityScreenSchema } from "@robinhood-agent/shared";
import { ResearchScreener } from "@/components/research/research-screener";
import { SectionPage } from "@/components/section-page";
import { equityResearchReads, equityResearchRepository } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ResearchScreenerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <SectionPage
      eyebrow="Local indexed screening"
      title="Equity screener"
      description="Filter the bounded Stock Token research universe using typed fundamental, valuation, freshness, and DEX-liquidity snapshots."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <ScreenerContent searchParams={searchParams} />
      </Suspense>
    </SectionPage>
  );
}

async function ScreenerContent({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePageSession("/research/screener");
  const selectedSavedId = first((await searchParams)["saved"]);
  const maxResults = getEnv().EQUITY_RESEARCH_MAX_SCREEN_RESULTS;
  const screens = await equityResearchRepository.listSavedScreens(session.user.id);
  const selected = screens.find((screen) => screen.id === selectedSavedId);
  const initialScreen = equityScreenSchema.parse({
    filters: selected?.screen.filters,
    sort: selected?.screen.sort,
    limit: Math.min(selected?.screen.limit ?? 50, maxResults),
  });
  const initial = await equityResearchReads.screen(initialScreen);
  return (
    <ResearchScreener
      key={selected?.id ?? ""}
      initialScreen={initialScreen}
      initialPage={initial.data}
      savedScreens={screens}
      maxResults={maxResults}
    />
  );
}
