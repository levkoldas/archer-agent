import { AlertTriangle, FileText, Info, LineChart as LineChartIcon } from "lucide-react";
import dynamic from "next/dynamic";
import {
  equityMetricApplicable,
  issuerApplicability,
  operatingMetricsApplicable,
  overviewKeyMetricKeys,
} from "@robinhood-agent/equity-research";
import { ResearchBriefPanel, ResearchWatchlistControl } from "@/components/research/research-actions";

// Recharts trend chart is code-split out of the initial research bundle; it
// only mounts when the overview has a financial trend to plot. No `ssr: false`
// here: the page is a Server Component, so next/dynamic renders the loading
// fallback during SSR and loads the chart client-side on hydration.
const ResearchTrendChart = dynamic(
  () => import("@/components/research/research-trend-chart").then((module) => module.ResearchTrendChart),
  { loading: () => <div className="h-56 animate-pulse rounded-xl bg-white/[0.02]" /> },
);
import { StockTokenDexChart } from "@/components/stocks/stock-token-dex-chart";
import { coverageLabel, formatResearchDate, metricContext, metricDisplay } from "@/lib/equity-research-format";
import { equityResearchReads, equityResearchRepository } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

export default async function ResearchOverviewPage({ params }: { params: Promise<{ securityId: string }> }) {
  const { securityId } = await params;
  const session = await requirePageSession(`/research/${securityId}`);
  const [overview, watchlists] = await Promise.all([
    equityResearchReads.overview(securityId, session.user.id),
    equityResearchRepository.listWatchlists(session.user.id),
  ]);
  const applicability = issuerApplicability({
    sic: overview.data.security.issuer?.sic ?? null,
    filingRegime: overview.data.security.issuer?.filingRegime ?? "unknown",
    securityType: overview.data.security.securityType,
  });
  const metricsByKey = new Map(overview.data.metrics.map((metric) => [metric.key, metric]));
  const applicableMetrics = overviewKeyMetricKeys.flatMap((key) => {
    const metric = metricsByKey.get(key);
    return metric && equityMetricApplicable(applicability, key) ? [metric] : [];
  });
  const showOperatingTrend =
    operatingMetricsApplicable(applicability) &&
    !["market_only", "filings_only", "unsupported"].includes(overview.data.security.coverageTier);
  const operatingTrendUnavailable = operatingMetricsApplicable(applicability)
    ? `Normalized quarterly trends are not yet available with ${coverageLabel(overview.data.security.coverageTier)} coverage.`
    : `Operating-company trends are not applicable to ${applicability.replaceAll("_", " ")} coverage.`;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(18rem,.75fr)]">
      <div className="space-y-4">
        <section className="rounded-xl border border-border/55 bg-card/40 p-4">
          <div className="mb-2 flex items-center gap-2">
            <Info className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">Issuer snapshot</h2>
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">{overview.data.deterministicSummary}</p>
          <div className="mt-4">
            <ResearchWatchlistControl securityId={overview.data.security.id} watchlists={watchlists} />
          </div>
        </section>
        <section aria-labelledby="key-metrics-heading">
          <h2 id="key-metrics-heading" className="mb-2 px-1 text-sm font-semibold">
            Key metrics
          </h2>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {applicableMetrics.map((metric) => (
              <div
                key={metric.key}
                className="rounded-xl border border-border/55 bg-card/40 p-3"
                title={`As of ${metric.periodEnd ?? "unavailable"}; sources ${metric.sourceIds.join(", ") || "none"}`}
              >
                <div className="text-[0.68rem] tracking-[0.08em] text-muted-foreground uppercase">{metric.label}</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums">{metricDisplay(metric)}</div>
                <div className="mt-1 text-[0.65rem] text-muted-foreground">{metricContext(metric)}</div>
              </div>
            ))}
            {applicableMetrics.length === 0 ? (
              <div className="col-span-full rounded-xl border border-dashed border-border/55 p-8 text-center text-sm text-muted-foreground">
                Operating-company metrics are not applicable or not available for this coverage tier.
              </div>
            ) : null}
          </div>
        </section>
        {showOperatingTrend ? (
          <section className="rounded-xl border border-border/55 bg-card/40 p-4" aria-labelledby="trend-heading">
            <div className="mb-2 flex items-center gap-2">
              <LineChartIcon className="size-4" />
              <h2 id="trend-heading" className="text-sm font-semibold">
                Quarterly analytical trend
              </h2>
            </div>
            <p className="mb-3 text-xs text-muted-foreground">
              Normalized SEC observations; derived quarters and restatements are marked in the Financials tab.
            </p>
            <ResearchTrendChart observations={overview.data.financialTrend} />
          </section>
        ) : (
          <section className="rounded-xl border border-dashed border-border/55 p-4">
            <h2 className="text-sm font-semibold">Coverage-specific view</h2>
            <p className="mt-2 text-xs text-muted-foreground">
              {operatingTrendUnavailable} Filing and token-market evidence remain available in their dedicated panels.
            </p>
          </section>
        )}
        <section className="rounded-xl border border-border/55 bg-card/40 p-4" aria-labelledby="token-chart-heading">
          <h2 id="token-chart-heading" className="text-sm font-semibold">
            Stock Token DEX market chart
          </h2>
          <p className="mb-3 text-xs text-muted-foreground">
            Selected DEX Screener pair execution market. This is not the issuer&apos;s official underlying stock chart.
          </p>
          <StockTokenDexChart
            symbol={overview.data.security.token.symbol}
            researchSecurityId={overview.data.security.id}
            tokenAddress={overview.data.security.token.address}
            chainId={overview.data.security.token.chainId}
          />
        </section>
        <ResearchBriefPanel securityId={overview.data.security.id} />
      </div>
      <aside className="space-y-4">
        <section className="rounded-xl border border-border/55 bg-card/40 p-4">
          <h2 className="text-sm font-semibold">Latest filings</h2>
          <div className="mt-3 space-y-2">
            {overview.data.latestFilings.map((filing) => (
              <a
                key={filing.id}
                href={`/research/${overview.data.security.id}/filings/${filing.accessionNumber}`}
                className="block rounded-lg border border-border/45 p-3 hover:border-primary/35"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold">
                    <FileText className="mr-1 inline size-3.5" />
                    {filing.form}
                    {filing.amendment ? "/A" : ""}
                  </span>
                  <span className="text-[0.65rem] text-muted-foreground">{formatResearchDate(filing.filedDate)}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{filing.title}</p>
              </a>
            ))}
            {overview.data.latestFilings.length === 0 ? (
              <p className="text-xs text-muted-foreground">No SEC filing metadata is indexed.</p>
            ) : null}
          </div>
        </section>
        <section className="rounded-xl border border-border/55 bg-card/40 p-4">
          <h2 className="text-sm font-semibold">Recent filing events</h2>
          <ol className="mt-3 space-y-3">
            {overview.data.recentEvents.map((event) => (
              <li key={event.id} className="border-l border-border pl-3">
                <div className="text-xs font-medium">
                  {event.title}
                  {event.estimated ? " (estimated)" : ""}
                </div>
                <div className="mt-0.5 text-[0.68rem] text-muted-foreground">
                  {formatResearchDate(event.occurredAt ?? event.announcedAt)} · confidence{" "}
                  {(event.confidence * 100).toFixed(0)}%
                </div>
                {event.summary ? <p className="mt-1 text-xs text-muted-foreground">{event.summary}</p> : null}
              </li>
            ))}
            {overview.data.recentEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground">No filing-derived events are indexed.</p>
            ) : null}
          </ol>
        </section>
        <section className="rounded-xl border border-amber-400/20 bg-amber-400/[0.035] p-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-amber-200" />
            <h2 className="text-sm font-semibold">Data quality & gaps</h2>
          </div>
          <ul className="mt-3 space-y-2 text-xs text-muted-foreground">
            {overview.data.dataGaps.map((gap) => (
              <li key={`${gap.code}:${gap.message}`}>
                <strong className="text-foreground">{gap.code.replaceAll("_", " ")}:</strong> {gap.message}
              </li>
            ))}
            {overview.data.dataGaps.length === 0 ? <li>No material data gaps are currently flagged.</li> : null}
          </ul>
        </section>
      </aside>
    </div>
  );
}
