import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { getTodoList } from "@robinhood-agent/db";
import { SectionPage } from "@/components/section-page";
import { TodosView } from "@/components/todos-view";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

export default function TodosPage() {
  return (
    <SectionPage
      eyebrow="Workspace"
      title="To-do"
      description="Keep quick tasks alongside your trading workflow. Drag to reorder and check off items when you finish them."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <TodosContent />
      </Suspense>
    </SectionPage>
  );
}

async function TodosContent() {
  const session = await requirePageSession("/todos");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  await queryClient.prefetchQuery({
    queryKey: queryKeys.todos,
    queryFn: () => getTodoList(session.user.id),
    staleTime: 5_000,
  });

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <TodosView />
    </HydrationBoundary>
  );
}
