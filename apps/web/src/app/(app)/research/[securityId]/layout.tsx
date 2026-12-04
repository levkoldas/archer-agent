import { Suspense } from "react";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { EquityResearchError } from "@robinhood-agent/equity-research";
import { ResearchSecurityHeader } from "@/components/research/research-security-header";
import { equityResearchReads } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

/**
 * Security detail layout. The header needs only the security identity +
 * price cards from the overview envelope; it streams inside its own Suspense
 * boundary so the page content below is not blocked by the (Valkey-cached)
 * overview aggregate on direct loads of /financials, /peers, /filings, …
 */
export default async function ResearchSecurityLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ securityId: string }>;
}) {
  await requirePageSession("/research");
  const { securityId } = await params;
  return (
    <section className="min-w-0">
      <Suspense fallback={<SecurityHeaderSkeleton />}>
        <ResearchSecurityHeaderBoundary securityId={securityId} />
      </Suspense>
      {children}
    </section>
  );
}

async function ResearchSecurityHeaderBoundary({ securityId }: { securityId: string }) {
  // The overview envelope is Valkey-cached for a short TTL, so the page's own
  // overview() read below reuses this payload instead of re-running the full
  // multi-query aggregate.
  const overview = await equityResearchReads.overview(securityId).catch((error: unknown) => {
    if (error instanceof EquityResearchError && error.code === "security_not_found") notFound();
    throw error;
  });
  return <ResearchSecurityHeader overview={overview.data} meta={overview.meta} />;
}

function SecurityHeaderSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <div className="h-8 w-56 animate-pulse rounded-lg bg-white/[0.03]" />
      <div className="h-16 animate-pulse rounded-xl bg-white/[0.03]" />
    </div>
  );
}
