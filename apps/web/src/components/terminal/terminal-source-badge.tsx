"use client";

import { relativeTime } from "@robinhood-agent/shared";

/**
 * Source-provenance badge (§96). Every Terminal price block states where it
 * came from: Robinhood RHJ (reference), selected DEX pair (execution market),
 * or the firm execution route.
 */
export function TerminalSourceBadge({
  source,
  generatedAt,
  label,
}: {
  source: "rhj" | "dex" | "execution";
  generatedAt?: string | null;
  label?: string;
}) {
  const meta: Record<typeof source, { text: string; title: string }> = {
    rhj: {
      text: "Source: Robinhood RHJ API",
      title: "Robinhood RHJ reference value (underlying × current multiplier)",
    },
    dex: {
      text: "Source: DEX Screener API",
      title: "Selected canonical Stock Token/USDG execution-market metadata from DEX Screener",
    },
    execution: {
      text: "Source: firm execution route",
      title: "Provider firm quote — not a market estimate",
    },
  };
  const entry = meta[source];
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[0.68rem] text-muted-foreground" title={entry.title}>
      <span className="inline-flex items-center gap-1 rounded-full bg-secondary/70 px-1.5 py-0.5 text-muted-foreground">
        {label ?? entry.text}
      </span>
      {generatedAt ? (
        <span className="whitespace-nowrap">
          {source === "rhj" ? "Generated" : source === "dex" ? "Observed" : "Quoted"} {relativeTime(generatedAt)}
        </span>
      ) : null}
    </span>
  );
}
