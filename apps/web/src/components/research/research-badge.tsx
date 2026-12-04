import type { EquityCoverageTier, EquityIdentityStatus } from "@robinhood-agent/shared";
import { Badge } from "@/components/ui/badge";
import { coverageLabel } from "@/lib/equity-research-format";

export function ResearchCoverageBadge({ coverage }: { coverage: EquityCoverageTier }) {
  const healthy = coverage === "full";
  const partial = coverage === "fundamentals_partial" || coverage === "filings_only" || coverage === "fund";
  return (
    <Badge
      variant="secondary"
      className={healthy ? "border-primary/30 bg-primary/10 text-primary" : partial ? "border-amber-400/30 bg-amber-400/10 text-amber-200" : "text-muted-foreground"}
    >
      {coverageLabel(coverage)}
    </Badge>
  );
}

export function ResearchIdentityBadge({ status }: { status: EquityIdentityStatus }) {
  return (
    <Badge variant="secondary" className={status === "resolved" ? "text-primary" : "text-amber-200"}>
      Identity: {status}
    </Badge>
  );
}
