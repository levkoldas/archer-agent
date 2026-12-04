import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { getScans } from "@robinhood-agent/robinhood";
import { ScansView } from "@/components/scans-view";
import { SectionPage } from "@/components/section-page";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

export default function ScansPage() {
  return (
    <SectionPage
      eyebrow="Market discovery"
      title="Scans"
      description="Build saved market scans, run them against current data and review the matching symbols."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <ScansContent />
      </Suspense>
    </SectionPage>
  );
}

async function ScansContent() {
  const session = await requirePageSession("/scans");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  await queryClient.prefetchQuery({
    queryKey: queryKeys.scans,
    queryFn: async () => ({ scans: await getScans(session.user.id) }),
    staleTime: 30_000,
  });

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <ScansView />
    </HydrationBoundary>
  );
}
