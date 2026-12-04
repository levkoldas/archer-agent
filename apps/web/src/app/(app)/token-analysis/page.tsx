import { Suspense } from "react";
import { SectionPage } from "@/components/section-page";
import { TokenAnalysisWorkspace } from "@/components/token-analysis/token-analysis-workspace";
import { requirePageSession } from "@/lib/page-session";
export default async function Page() {
  await requirePageSession("/token-analysis");
  return (
    <SectionPage
      eyebrow="Robinhood Chain"
      title="Token analysis"
      description="Explore contract evidence, market structure and token economics."
    >
      <Suspense fallback={<p role="status">Loading…</p>}>
        <TokenAnalysisWorkspace />
      </Suspense>
    </SectionPage>
  );
}
