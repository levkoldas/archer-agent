import { Suspense } from "react";
import { notFound } from "next/navigation";
import { equityWatchlistSchema } from "@robinhood-agent/shared";
import { ResearchWatchlistView } from "@/components/research/research-watchlist";
import { SectionPage } from "@/components/section-page";
import { equityResearchRepository } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

export default function ResearchWatchlistPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <SectionPage
      eyebrow="Saved research"
      title="Watchlist"
      description="A private, account-scoped set of covered securities with aggregate refresh prioritization."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <WatchlistContent params={params} />
      </Suspense>
    </SectionPage>
  );
}

async function WatchlistContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePageSession(`/research/watchlists/${id}`);
  const watchlist = await equityResearchRepository.getWatchlist(session.user.id, id);
  if (!watchlist) notFound();
  return <ResearchWatchlistView initial={equityWatchlistSchema.parse(watchlist)} />;
}
