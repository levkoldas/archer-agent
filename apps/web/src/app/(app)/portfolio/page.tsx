import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { getPortfolioSnapshot } from "@robinhood-agent/robinhood";
import { PortfolioTabs } from "@/components/chain/portfolio-tabs";
import { SectionPage } from "@/components/section-page";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

/**
 * Portfolio. The shell streams immediately; the brokerage snapshot prefetch
 * happens in a suspended server component so navigation is never blocked by
 * the (Valkey-cached, but on-miss MCP-backed) snapshot fetch.
 */
export default function PortfolioPage() {
  return (
    <SectionPage
      eyebrow="Your accounts"
      title="Portfolio"
      description="Brokerage holdings from your connected Robinhood account, and your Robinhood Chain wallet — kept separate and never combined."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <PortfolioContent />
      </Suspense>
    </SectionPage>
  );
}

async function PortfolioContent() {
  const session = await requirePageSession("/portfolio");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  await queryClient.prefetchQuery({
    queryKey: queryKeys.portfolio(),
    queryFn: () => getPortfolioSnapshot(session.user.id),
    staleTime: 30_000,
  });

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <PortfolioTabs />
    </HydrationBoundary>
  );
}
