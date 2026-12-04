import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { listAutomations } from "@robinhood-agent/automations";
import { AutomationsView } from "@/components/automations-view";
import { SectionPage } from "@/components/section-page";
import { toAutomationView } from "@/lib/automation-public-view";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

export default function AutomationsPage() {
  return (
    <SectionPage
      eyebrow="Scheduled investing"
      title="Automations"
      description="Create recurring orders and price-based rules, then pause, resume or update them whenever you want."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <AutomationsContent />
      </Suspense>
    </SectionPage>
  );
}

async function AutomationsContent() {
  const session = await requirePageSession("/automations");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  try {
    await queryClient.prefetchQuery({
      queryKey: queryKeys.automations,
      queryFn: async () => ({ automations: (await listAutomations(session.user.id)).map(toAutomationView) }),
      staleTime: 15_000,
    });
  } catch {
    // Prefetch is best-effort; the client query renders its own fallback.
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <AutomationsView />
    </HydrationBoundary>
  );
}
