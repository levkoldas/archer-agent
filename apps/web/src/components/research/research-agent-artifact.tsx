"use client";

import Link from "next/link";
import { BookOpen, FileText, Scale, ShieldCheck } from "lucide-react";
import type { EquityResearchArtifact } from "@robinhood-agent/shared";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ResearchCoverageBadge } from "@/components/research/research-badge";
import { ResearchTrendChart } from "@/components/research/research-trend-chart";
import { formatResearchDate, formatResearchValue, metricDisplay } from "@/lib/equity-research-format";

export function ResearchAgentArtifact({ artifact }: { artifact: EquityResearchArtifact }) {
  switch (artifact.kind) {
    case "equity_research_snapshot": {
      const { overview } = artifact;
      return (
        <Card className="border-primary/20">
          <CardHeader>
            <div className="flex items-start justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <BookOpen className="size-4" /> {overview.security.token.symbol} equity research
                </CardTitle>
                <CardDescription>
                  {overview.security.displayName} · cutoff {formatResearchDate(artifact.dataCutoff)}
                </CardDescription>
              </div>
              <ResearchCoverageBadge coverage={overview.security.coverageTier} />
            </div>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground text-sm leading-relaxed">{overview.deterministicSummary}</p>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {overview.metrics.slice(0, 4).map((metric) => (
                <div key={metric.key} className="bg-background/40 rounded-lg p-2">
                  <div className="text-muted-foreground truncate text-[0.62rem] uppercase">{metric.label}</div>
                  <div className="mt-1 font-mono text-xs">{metricDisplay(metric)}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                <ShieldCheck className="mr-1 inline size-3.5" /> {artifact.sources.length} indexed sources
              </span>
              <Link prefetch={false} href={`/research/${overview.security.id}`} className="text-primary hover:underline">
                Open full research →
              </Link>
            </div>
          </CardContent>
        </Card>
      );
    }
    case "equity_financial_series":
      return (
        <Card>
          <CardHeader>
            <CardTitle>{artifact.financials.security.token.symbol} financial series</CardTitle>
            <CardDescription>
              {artifact.financials.statement.replaceAll("_", " ")} · {artifact.financials.periodicity} · normalized SEC
              observations
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ResearchTrendChart observations={artifact.financials.observations} />
            <div className="mt-2 text-right">
              <Link
                prefetch={false}
                href={`/research/${artifact.financials.security.id}/financials?statement=${artifact.financials.statement}&periodicity=${artifact.financials.periodicity}`}
                className="text-primary text-xs hover:underline"
              >
                Open sourced financial table →
              </Link>
            </div>
          </CardContent>
        </Card>
      );
    case "equity_comparison":
      return (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Scale className="size-4" /> Equity comparison
            </CardTitle>
            <CardDescription>
              {artifact.comparison.securities.map((security) => security.token.symbol).join(" · ")} · cutoff{" "}
              {formatResearchDate(artifact.dataCutoff)}
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-right text-xs">
              <thead>
                <tr>
                  <th className="text-muted-foreground py-2 text-left">Metric</th>
                  {artifact.comparison.securities.map((security) => (
                    <th key={security.id} className="px-2 py-2">
                      <Link prefetch={false} href={`/research/${security.id}`} className="hover:text-primary hover:underline">
                        {security.token.symbol}
                      </Link>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {artifact.comparison.rows.slice(0, 12).map((row) => (
                  <tr key={row.metric} className="border-border/45 border-t">
                    <th className="py-2 text-left font-medium">{row.label}</th>
                    {row.values.map((metric, index) => (
                      <td key={index} className="px-2 py-2 font-mono">
                        {row.applicability[index]
                          ? metric
                            ? formatResearchValue(metric.value, {
                                currency: metric.currency,
                                unit: metric.unit,
                                compact: true,
                              })
                            : "—"
                          : "N/A"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      );
    case "equity_filing_list":
      return (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="size-4" /> {artifact.security.token.symbol} filings
            </CardTitle>
            <CardDescription>Indexed SEC metadata · cutoff {formatResearchDate(artifact.dataCutoff)}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {artifact.filings.slice(0, 8).map((filing) => (
                <li
                  key={filing.id}
                  className="bg-background/35 flex items-center justify-between gap-3 rounded-lg p-2 text-xs"
                >
                  <span>
                    <strong>{filing.form}</strong>
                    <span className="text-muted-foreground ml-2">
                      {formatResearchDate(filing.filedDate)} · {filing.category.replaceAll("_", " ")}
                    </span>
                  </span>
                  <Link
                    prefetch={false}
                    href={`/research/${artifact.security.id}/filings/${filing.accessionNumber}`}
                    className="text-primary hover:underline"
                  >
                    View
                  </Link>
                </li>
              ))}
            </ul>
            <div className="mt-3 text-right">
              <Link prefetch={false} href={`/research/${artifact.security.id}/filings`} className="text-primary text-xs hover:underline">
                All filings →
              </Link>
            </div>
          </CardContent>
        </Card>
      );
    case "equity_research_sources":
      return (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="size-4" /> Research sources
            </CardTitle>
            <CardDescription>
              {artifact.sources.length} provenance records · cutoff {formatResearchDate(artifact.dataCutoff)}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {artifact.sources.slice(0, 12).map((source) => (
                <li key={source.id} className="text-xs">
                  <span className="font-medium">{source.label}</span>
                  <span className="text-muted-foreground ml-2">
                    {source.provider} · {formatResearchDate(source.asOf ?? source.retrievedAt)}
                  </span>
                  {source.url ? (
                    <a href={source.url} target="_blank" rel="noreferrer" className="text-primary ml-2 hover:underline">
                      Source
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className="mt-3 text-right">
              <Link prefetch={false} href={`/research/${artifact.securityId}`} className="text-primary text-xs hover:underline">
                Open research →
              </Link>
            </div>
          </CardContent>
        </Card>
      );
  }
}
