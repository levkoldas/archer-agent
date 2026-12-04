import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { getCachedStocksOverview } from "@robinhood-agent/chain-service";
import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { SectionPage } from "@/components/section-page";
import { StocksWorkspace } from "@/components/stocks/stocks-workspace";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

/**
 * /stocks — authenticated Stock Tokens workspace (§1, §24-§30).
 *
 * Follows the same server-prefetch/TanStack Query hydration pattern as
 * Portfolio and Scans: the overview is prefetched server-side so the initial
 * navigation has no blank client-only loading state. The prefetch reads the
 * worker-owned Valkey cache (building on miss) exactly like the BFF route, so
 * page navigation and the client query share one payload. The reference price
 * is the Robinhood RHJ midpoint × currentMultiplier; the DEX columns and the
 * selected-token chart come from the selected DEX Screener pair. The chart
 * for the URL-selected symbol loads client-side through the BFF.
 */
export default function StocksPage() {
  return (
    <SectionPage
      eyebrow="Robinhood Chain"
      title="Stock Tokens"
      description="Robinhood RHJ reference prices for the complete Stock Token universe plus selected DEX Screener market data — searchable, sortable, and independent of any brokerage connection."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <StocksContent />
      </Suspense>
    </SectionPage>
  );
}

async function StocksContent() {
  const session = await requirePageSession("/stocks");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  try {
    await queryClient.prefetchQuery({
      queryKey: queryKeys.stocksOverview,
      queryFn: () => getCachedStocksOverview(STOCK_TOKEN_CHAIN_ID),
      staleTime: 30_000,
    });
  } catch {
    // Prefetch is best-effort; the client query renders its own fallback.
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <StocksWorkspace />
    </HydrationBoundary>
  );
}
