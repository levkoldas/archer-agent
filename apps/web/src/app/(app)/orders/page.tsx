import { Suspense } from "react";
import { dehydrate, HydrationBoundary, QueryClient } from "@tanstack/react-query";
import { listTradeActivity } from "@robinhood-agent/trade-service";
import { OrderActivity } from "@/components/order-activity";
import { PendingTrades } from "@/components/pending-trades";
import { SectionPage } from "@/components/section-page";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { toActivityRow } from "@/lib/orders-activity";
import { requirePageSession } from "@/lib/page-session";
import { createQueryKeys } from "@/lib/query-keys";
import { getUserQueryScope } from "@/lib/page-query-scope";

export default function OrdersPage() {
  return (
    <SectionPage
      eyebrow="Trading activity"
      title="Orders & approvals"
      description="Review trades that need your approval and follow recent order activity. You remain in control of every trade that requires confirmation."
    >
      <Breadcrumb className="mb-4">
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/agent">Agent</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>Orders</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <OrdersContent />
      </Suspense>
    </SectionPage>
  );
}

async function OrdersContent() {
  const session = await requirePageSession("/orders");
  const queryKeys = createQueryKeys(await getUserQueryScope(session.user.id));
  const queryClient = new QueryClient();

  try {
    await queryClient.prefetchQuery({
      queryKey: queryKeys.orders("recent"),
      queryFn: async () => {
        const rows = await listTradeActivity(session.user.id, 100);
        return { filter: "recent", orders: rows.map(toActivityRow) };
      },
      staleTime: 30_000,
    });
  } catch {
    // Prefetch is best-effort; the client query renders its own fallback.
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <PendingTrades />
      <OrderActivity />
    </HydrationBoundary>
  );
}
