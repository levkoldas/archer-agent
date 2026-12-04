import { Suspense } from "react";
import { z } from "zod";
import { SectionPage } from "@/components/section-page";
import { TokenAnalysisReport } from "@/components/token-analysis/token-analysis-workspace";
import { requirePageSession } from "@/lib/page-session";
export default async function Page({ params }: { params: Promise<{ analysisId: string }> }) {
  const id = z
    .string()
    .uuid()
    .parse((await params).analysisId);
  await requirePageSession(`/token-analysis/reports/${id}`);
  return (
    <SectionPage
      eyebrow="Robinhood Chain"
      title="Token analysis"
      description="Explore contract evidence, market structure and token economics."
    >
      <Suspense fallback={<p role="status">Loading…</p>}>
        <TokenAnalysisReport analysisId={id} />
      </Suspense>
    </SectionPage>
  );
}
