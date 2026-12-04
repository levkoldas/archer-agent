import { Suspense } from "react";
import Link from "next/link";
import { EquityResearchError } from "@robinhood-agent/equity-research";
import { equityFinancialsSchema } from "@robinhood-agent/shared";
import type { EquityFinancialObservation, ResearchSourceRef } from "@robinhood-agent/shared";
import { formatResearchDate, formatResearchValue } from "@/lib/equity-research-format";
import { equityResearchReads } from "@/lib/equity-research";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function FinancialCell({
  observation,
  sources,
}: {
  observation: EquityFinancialObservation | undefined;
  sources: ReadonlyMap<string, ResearchSourceRef>;
}) {
  if (!observation)
    return (
      <span className="text-muted-foreground" title="Not filed or not applicable">
        —
      </span>
    );
  return (
    <details className="group relative">
      <summary className="hover:text-primary focus-visible:outline-primary cursor-pointer list-none font-mono text-xs tabular-nums">
        {formatResearchValue(observation.value, {
          currency: observation.currency,
          unit: observation.unit,
          compact: true,
        })}
        {observation.restated ? <sup className="ml-1 text-amber-200">R</sup> : null}
        {observation.derivation !== "direct" ? <sup className="text-primary ml-1">D</sup> : null}
      </summary>
      <div className="border-border bg-popover absolute right-0 z-20 mt-2 w-72 rounded-lg border p-3 text-left text-[0.68rem] shadow-xl">
        <div className="font-semibold">Cell provenance</div>
        <dl className="text-muted-foreground mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt>Period</dt>
          <dd>
            {observation.periodStart ?? "instant"} → {observation.periodEnd}
          </dd>
          <dt>Derivation</dt>
          <dd>{observation.derivation.replaceAll("_", " ")}</dd>
          <dt>Unit</dt>
          <dd>
            {observation.unit}
            {observation.currency ? ` · ${observation.currency}` : ""}
          </dd>
          <dt>Confidence</dt>
          <dd>{(observation.confidence * 100).toFixed(0)}%</dd>
          <dt>Filed</dt>
          <dd>{formatResearchDate(observation.filedAt)}</dd>
          <dt>Accession</dt>
          <dd>
            {observation.accessionNumbers.length
              ? observation.accessionNumbers.map((accession, index) => {
                  const source = sources.get(`sec-filing:${accession}`);
                  return source?.url ? (
                    <span key={accession}>
                      {index > 0 ? ", " : ""}
                      <a href={source.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                        {accession}
                      </a>
                    </span>
                  ) : (
                    <span key={accession}>
                      {index > 0 ? ", " : ""}
                      {accession}
                    </span>
                  );
                })
              : "Unavailable"}
          </dd>
          <dt>Quality</dt>
          <dd>{observation.qualityFlags.join(", ") || "No flags"}</dd>
          <dt>Sources</dt>
          <dd className="break-all">{observation.sourceIds.join(", ") || "Unavailable"}</dd>
        </dl>
      </div>
    </details>
  );
}

function csvValue(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function financialsCsv(observations: readonly EquityFinancialObservation[]): string {
  const header = [
    "metric",
    "period_start",
    "period_end",
    "fiscal_year",
    "fiscal_period",
    "periodicity",
    "value",
    "unit",
    "currency",
    "derivation",
    "restated",
    "filed_at",
    "accessions",
    "source_ids",
    "quality_flags",
    "confidence",
  ];
  const rows = observations.map((observation) => [
    observation.metricKey,
    observation.periodStart,
    observation.periodEnd,
    observation.fiscalYear,
    observation.fiscalPeriod,
    observation.periodicity,
    observation.value,
    observation.unit,
    observation.currency,
    observation.derivation,
    observation.restated,
    observation.filedAt,
    observation.accessionNumbers.join("|"),
    observation.sourceIds.join("|"),
    observation.qualityFlags.join("|"),
    observation.confidence,
  ]);
  return [header, ...rows].map((row) => row.map(csvValue).join(",")).join("\r\n");
}

export default function ResearchFinancialsPage({
  params,
  searchParams,
}: {
  params: Promise<{ securityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
      <FinancialsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function FinancialsContent({
  params,
  searchParams,
}: {
  params: Promise<{ securityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { securityId } = await params;
  const query = await searchParams;
  const statementInput = first(query["statement"]);
  const periodicityInput = first(query["periodicity"]);
  const statement =
    (["income", "balance", "cash_flow", "shares"] as const).find((value) => value === statementInput) ?? "income";
  const periodicity = periodicityInput === "annual" ? "annual" : "quarter";
  let response: Awaited<ReturnType<typeof equityResearchReads.financials>>;
  try {
    response = await equityResearchReads.financials(securityId, {
      statement,
      periodicity,
      limit: periodicity === "annual" ? 5 : 12,
    });
  } catch (error) {
    if (!(error instanceof EquityResearchError) || error.code !== "data_not_ingested") throw error;
    return (
      <div className="border-border/55 rounded-xl border border-dashed p-12 text-center">
        <h2 className="text-sm font-semibold">Financial data is being indexed</h2>
        <p className="text-muted-foreground mx-auto mt-1 max-w-xl text-xs">
          This security is available for market research, but normalized SEC financial observations are not available
          yet. The page will populate from the local index after issuer resolution and ingestion complete.
        </p>
      </div>
    );
  }
  const data = equityFinancialsSchema.parse(response.data);
  const periods = [...new Set(data.observations.map((observation) => observation.periodEnd))].sort().reverse();
  const metrics = [...new Set(data.observations.map((observation) => observation.metricKey))];
  const sources = new Map(response.meta.sources.map((source) => [source.id, source]));
  const csvHref = `data:text/csv;charset=utf-8,${encodeURIComponent(financialsCsv(data.observations))}`;
  return (
    <div className="space-y-4">
      <div className="border-border/55 bg-card/35 flex flex-wrap items-end justify-between gap-3 rounded-xl border p-3">
        <div>
          <h2 className="text-sm font-semibold">Normalized analytical financials</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Comparable SEC XBRL observations—not a reconstruction of the audited filed statements. Open each source
            filing for the authoritative presentation.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          {(["income", "balance", "cash_flow", "shares"] as const).map((value) => (
            <Link
              key={value}
              prefetch={false}
              href={`/research/${securityId}/financials?statement=${value}&periodicity=${periodicity}`}
              className={`rounded-lg border px-2.5 py-1.5 ${statement === value ? "border-primary/50 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}
            >
              {value.replaceAll("_", " ")}
            </Link>
          ))}
          <span className="border-border mx-1 border-l" />
          {(["quarter", "annual"] as const).map((value) => (
            <Link
              key={value}
              prefetch={false}
              href={`/research/${securityId}/financials?statement=${statement}&periodicity=${value}`}
              className={`rounded-lg border px-2.5 py-1.5 ${periodicity === value ? "border-primary/50 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}
            >
              {value === "quarter" ? "Quarterly" : "Annual"}
            </Link>
          ))}
          {data.observations.length > 0 ? (
            <a
              href={csvHref}
              download={`${data.security.primaryTicker ?? data.security.token.symbol}-${statement}-${periodicity}.csv`}
              className="border-border text-muted-foreground hover:text-foreground rounded-lg border px-2.5 py-1.5"
            >
              Export CSV
            </a>
          ) : null}
        </div>
      </div>
      {data.observations.length === 0 ? (
        <div className="border-border/55 rounded-xl border border-dashed p-12 text-center">
          <h2 className="text-sm font-semibold">No compatible observations</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            This statement or period type is not filed, not applicable, or not yet normalized for this issuer.
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {metrics.map((metric) => (
              <section key={metric} className="border-border/55 bg-card/35 rounded-xl border p-3">
                <h3 className="text-xs font-semibold capitalize">{metric.replaceAll("_", " ")}</h3>
                <dl className="divide-border/40 mt-3 divide-y">
                  {periods.map((period) => (
                    <div key={period} className="flex items-center justify-between gap-3 py-2">
                      <dt className="text-muted-foreground text-[0.68rem]">
                        {period}
                        <span className="ml-1">
                          {data.observations.find((item) => item.periodEnd === period)?.fiscalPeriod ?? periodicity}
                        </span>
                      </dt>
                      <dd>
                        <FinancialCell
                          observation={data.observations.find(
                            (item) => item.metricKey === metric && item.periodEnd === period,
                          )}
                          sources={sources}
                        />
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
          <div className="border-border/55 bg-card/35 hidden overflow-x-auto rounded-xl border md:block">
            <table className="w-full min-w-[760px] border-collapse text-right">
              <thead className="text-muted-foreground bg-background/35 text-[0.68rem]">
                <tr>
                  <th className="bg-background sticky left-0 z-10 px-4 py-3 text-left">Metric</th>
                  {periods.map((period) => (
                    <th key={period} className="px-4 py-3">
                      <div>{period}</div>
                      <div className="font-normal">
                        {data.observations.find((item) => item.periodEnd === period)?.fiscalPeriod ?? periodicity}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {metrics.map((metric) => (
                  <tr key={metric} className="border-border/45 border-t">
                    <th scope="row" className="bg-card sticky left-0 z-10 px-4 py-3 text-left text-xs font-medium">
                      {metric.replaceAll("_", " ")}
                    </th>
                    {periods.map((period) => (
                      <td key={period} className="px-4 py-3">
                        <FinancialCell
                          observation={data.observations.find(
                            (item) => item.metricKey === metric && item.periodEnd === period,
                          )}
                          sources={sources}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="text-muted-foreground flex flex-wrap gap-4 px-1 text-[0.68rem]">
        <span>
          <sup className="text-amber-200">R</sup> restated/amended evidence
        </span>
        <span>
          <sup className="text-primary">D</sup> deterministically derived value
        </span>
        <span>Reported currency only; conversion is shown only when an indexed FX view exists.</span>
      </div>
    </div>
  );
}
