import { Suspense } from "react";
import { getEnv } from "@robinhood-agent/config";
import { equityCompareInputSchema } from "@robinhood-agent/shared";
import { ResearchCompareBuilder } from "@/components/research/research-compare-builder";
import { ResearchCoverageBadge } from "@/components/research/research-badge";
import { SectionPage } from "@/components/section-page";
import { formatResearchValue } from "@/lib/equity-research-format";
import { equityResearchReads, equityResearchRepository } from "@/lib/equity-research";
import { requirePageSession } from "@/lib/page-session";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ResearchComparePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <SectionPage
      eyebrow="Cross-sectional research"
      title="Compare equities"
      description="Compare up to four resolved securities using latest and TTM normalized metrics. Fiscal periods remain explicitly labelled."
    >
      <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
        <CompareContent searchParams={searchParams} />
      </Suspense>
    </SectionPage>
  );
}

async function CompareContent({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageSession("/research/compare");
  const maxSecurities = getEnv().EQUITY_RESEARCH_MAX_COMPARE_SECURITIES;
  const raw = first((await searchParams)["securities"]) ?? "";
  const candidateIds = [
    ...new Set(
      raw
        .split(",")
        .map((id) => id.trim().toLowerCase())
        .filter((id) => equityCompareInputSchema.shape.securityIds.element.safeParse(id).success),
    ),
  ].slice(0, maxSecurities);
  const universe = await equityResearchReads.universe({ query: "", limit: 100 });
  const options = new Map(universe.data.items.map(({ security }) => [security.id, security]));
  const missingIds = candidateIds.filter((id) => !options.has(id));
  if (missingIds.length) {
    const selectedSecurities = await equityResearchRepository.getSecuritiesByIds(missingIds);
    for (const [id, security] of selectedSecurities) options.set(id, security);
  }
  const initialIds = candidateIds.filter((id) => options.has(id));
  const parsed = equityCompareInputSchema.safeParse({ securityIds: initialIds });
  const comparison = parsed.success ? await equityResearchReads.compare(parsed.data) : null;
  return (
    <div className="space-y-4">
      <ResearchCompareBuilder
        key={initialIds.join(",")}
        securities={[...options.values()]}
        initialCursor={universe.data.nextCursor}
        initialIds={initialIds}
        maxSecurities={maxSecurities}
      />
      {!comparison ? (
        <div className="border-border/55 rounded-xl border border-dashed p-12 text-center">
          <h2 className="text-sm font-semibold">Choose at least two securities</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Comparisons are bounded to {maxSecurities} stable security IDs and never join on symbols.
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {comparison.data.rows.map((row) => (
              <section key={row.metric} className="border-border/55 bg-card/35 rounded-xl border p-3">
                <h2 className="text-xs font-semibold">{row.label}</h2>
                <dl className="divide-border/40 mt-2 divide-y">
                  {row.values.map((metric, index) => {
                    const security = comparison.data.securities[index];
                    const applicable = row.applicability[index];
                    return (
                      <div key={security?.id ?? index} className="flex items-start justify-between gap-3 py-2">
                        <dt className="min-w-0 text-[0.68rem]">
                          <span className="font-medium">{security?.token.symbol}</span>
                          <span className="text-muted-foreground ml-1 truncate">{security?.displayName}</span>
                        </dt>
                        <dd className="shrink-0 text-right text-xs">
                          {applicable ? (
                            metric ? (
                              <>
                                <span className="font-mono tabular-nums">
                                  {formatResearchValue(metric.value, {
                                    currency: metric.currency,
                                    unit: metric.unit,
                                    compact: true,
                                  })}
                                </span>
                                <span className="text-muted-foreground block text-[0.6rem]">
                                  {metric.periodicity ?? "snapshot"} · {metric.periodEnd ?? "current"}
                                </span>
                              </>
                            ) : (
                              <span className="text-muted-foreground">Unavailable</span>
                            )
                          ) : (
                            <span className="text-muted-foreground">Not applicable</span>
                          )}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
            ))}
          </div>
          <div className="border-border/55 bg-card/35 hidden overflow-x-auto rounded-xl border md:block">
            <table className="w-full min-w-[760px] border-collapse text-right text-xs">
              <thead className="bg-background/35">
                <tr>
                  <th className="bg-background text-muted-foreground sticky left-0 z-10 px-4 py-3 text-left">
                    Metric
                  </th>
                  {comparison.data.securities.map((security) => (
                    <th key={security.id} className="min-w-40 px-4 py-3 align-top">
                      <div>{security.token.symbol}</div>
                      <div className="text-muted-foreground mt-0.5 font-normal">{security.displayName}</div>
                      <div className="mt-2">
                        <ResearchCoverageBadge coverage={security.coverageTier} />
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {comparison.data.rows.map((row) => (
                  <tr key={row.metric} className="border-border/45 border-t">
                    <th scope="row" className="bg-card sticky left-0 z-10 px-4 py-3 text-left font-medium">
                      {row.label}
                    </th>
                    {row.values.map((metric, index) => (
                      <td
                        key={comparison.data.securities[index]?.id ?? index}
                        className={`px-4 py-3 ${row.applicability[index] ? "" : "bg-white/[0.015]"}`}
                      >
                        {row.applicability[index] ? (
                          metric ? (
                            <div>
                              <span className="font-mono tabular-nums">
                                {formatResearchValue(metric.value, {
                                  currency: metric.currency,
                                  unit: metric.unit,
                                  compact: true,
                                })}
                              </span>
                              <span className="text-muted-foreground block text-[0.62rem]">
                                {metric.periodicity ?? "snapshot"} · {metric.periodEnd ?? "current"}
                              </span>
                              {metric.qualityFlags.length ? (
                                <span className="block text-[0.6rem] text-amber-200">
                                  {metric.qualityFlags.join(", ")}
                                </span>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">Unavailable</span>
                          )
                        ) : (
                          <span
                            className="text-muted-foreground"
                            title="This metric is not applicable to the security type"
                          >
                            Not applicable
                          </span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {comparison ? (
        <p className="text-muted-foreground px-1 text-[0.68rem]">
          Values use each issuer&apos;s latest compatible/TTM period rather than naïvely aligned calendar quarters.
          Source cutoff{" "}
          {comparison.meta.freshestSourceAt
            ? new Date(comparison.meta.freshestSourceAt).toLocaleString("en", { timeZone: "UTC" })
            : "unavailable"}
          .
        </p>
      ) : null}
    </div>
  );
}
