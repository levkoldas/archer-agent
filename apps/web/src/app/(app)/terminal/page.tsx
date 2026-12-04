import { headers } from "next/headers";
import { GET as terminalUniverse } from "@/app/api/terminal/universe/route";
import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { SectionPage } from "@/components/section-page";
import { TradingTerminalWorkspace } from "@/components/terminal/trading-terminal-workspace";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

/**
 * /terminal — the authenticated In-App Stock Token Trading Terminal (§18).
 *
 * Server-prefetches the market universe so the initial navigation has no
 * blank client-only state, then hydrates the workspace. The workspace
 * implements the two-level quote model: local market estimates on the ticket,
 * firm provider quotes only on Review, frozen in the review panel with a
 * countdown. All executable quote material stays server-side behind opaque
 * quote handles.
 */
export default function TerminalPage() {
  return (
    <SectionPage
      eyebrow="Robinhood Chain · Stock Tokens"
      title="Trading Terminal"
      description="Buy and sell canonical Robinhood Stock Tokens against USDG on Robinhood Chain. RHJ reference prices and DEX execution-market data are shown as the distinct series they are."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <TerminalContent />
      </Suspense>
    </SectionPage>
  );
}

async function TerminalContent() {
  const session = await requirePageSession("/terminal");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  try {
    await queryClient.prefetchQuery({
      queryKey: queryKeys.terminalUniverse,
      queryFn: async () => {
        const response = await terminalUniverse(new Request("http://localhost/api/terminal/universe", { headers: await headers() }));
        if (!response.ok) throw new Error("Terminal universe unavailable");
        return await response.json() as unknown;
      },
      staleTime: 30_000,
    });
  } catch {
    // Prefetch is best-effort; the client query renders its own fallback.
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <TradingTerminalWorkspace />
    </HydrationBoundary>
  );
}
