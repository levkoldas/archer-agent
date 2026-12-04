import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { getWatchlists } from "@robinhood-agent/robinhood";
import { SectionPage } from "@/components/section-page";
import { WatchlistsView } from "@/components/watchlists-view";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

export default function WatchlistsPage() {
  return (
    <SectionPage
      eyebrow="Market tracking"
      title="Watchlists"
      description="Create and manage Robinhood watchlists so the symbols you care about are always easy to find."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <WatchlistsContent />
      </Suspense>
    </SectionPage>
  );
}

async function WatchlistsContent() {
  const session = await requirePageSession("/watchlists");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  await queryClient.prefetchQuery({
    queryKey: queryKeys.watchlists,
    queryFn: async () => ({ watchlists: await getWatchlists(session.user.id) }),
    staleTime: 15_000,
  });

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <WatchlistsView />
    </HydrationBoundary>
  );
}
