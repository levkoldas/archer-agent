import { Suspense } from "react";
import { ConnectionsPageContent } from "@/components/connections/connections-page";
import { SectionPage } from "@/components/section-page";
import { requirePageSession } from "@/lib/page-session";

export default function ConnectionsPage() {
  return (
    <SectionPage
      eyebrow="Trusted sources"
      title="Connections"
      description="Connect trusted data and services Archer can use."
    >
      <Suspense fallback={<div className="bg-secondary/50 h-72 animate-pulse rounded-2xl" />}>
        <ConnectionsContent />
      </Suspense>
    </SectionPage>
  );
}

async function ConnectionsContent() {
  await requirePageSession("/connections");
  return <ConnectionsPageContent />;
}
