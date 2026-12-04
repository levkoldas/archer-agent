import { ResearchOperations } from "@/components/research/research-operations";
import { SectionPage } from "@/components/section-page";
import { getEquityResearchOperationsSnapshot, requireEquityResearchAdmin } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

export default async function ResearchOperationsPage() {
  const session = await requirePageSession("/research/operations");
  requireEquityResearchAdmin(session.user.id);
  const snapshot = await getEquityResearchOperationsSnapshot();
  return <SectionPage eyebrow="Restricted operations" title="Equity Research operations" description="Provider controls, queue health, sync lag, identity review, coverage, documents, and targeted deterministic rebuilds."><ResearchOperations initial={snapshot} /></SectionPage>;
}
