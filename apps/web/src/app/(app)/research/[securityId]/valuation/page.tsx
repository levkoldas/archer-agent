import { Suspense } from "react";
import { Calculator, CircleSlash, ShieldAlert } from "lucide-react";
import type { EquityMetricKey, ResearchSourceRef, SourcedMetricCalculationInput } from "@robinhood-agent/shared";
import { equityMetricApplicable, issuerApplicability } from "@robinhood-agent/equity-research";
import {
  formatResearchDate,
  formatResearchDateTime,
  formatResearchValue,
  metricDisplay,
} from "@/lib/equity-research-format";
import { equityResearchReads } from "@/lib/equity-research";

const valuationKeys = new Set<EquityMetricKey>([
  "market_cap",
  "enterprise_value",
  "pe",
  "ps",
  "pb",
  "ev_sales",
  "ev_operating_income",
  "fcf_yield",
  "earnings_yield",
]);
const valuationInputKeys: EquityMetricKey[] = [
  "shares_outstanding",
  "cash",
  "short_term_debt",
  "long_term_debt",
  "total_debt",
  "preferred_equity",
  "noncontrolling_interest",
  "revenue",
  "net_income_common",
  "operating_income",
  "free_cash_flow",
  "common_equity",
];

function calculationInputValue(value: string | null, currency: string | null, unit: string | null): string {
  return formatResearchValue(value, { currency, unit, compact: Math.abs(Number(value ?? 0)) >= 1_000_000 });
}

function ValuationCalculationInputs({
  inputs,
  sourceById,
}: {
  inputs: readonly SourcedMetricCalculationInput[];
  sourceById: ReadonlyMap<string, ResearchSourceRef>;
}) {
  if (inputs.length === 0) return null;
  return (
    <div>
      <dt className="text-foreground font-medium">Calculation inputs</dt>
      <dd>
        <ul className="mt-1.5 space-y-2">
          {inputs.map((input) => {
            const calculationDiffers =
              input.originalValue !== input.calculationValue || input.originalCurrency !== input.calculationCurrency;
            return (
              <li key={input.key} className="border-border/45 bg-background/35 rounded-md border p-2">
                <div className="text-foreground font-medium">{input.label}</div>
                <div className="mt-0.5 font-mono tabular-nums">
                  Original: {calculationInputValue(input.originalValue, input.originalCurrency, input.unit)}
                </div>
                {calculationDiffers || input.conversion ? (
                  <div className="font-mono tabular-nums">
                    Used: {calculationInputValue(input.calculationValue, input.calculationCurrency, input.unit)}
                  </div>
                ) : null}
                <div className="mt-0.5">Input as of {formatResearchDateTime(input.asOf)}</div>
                {input.conversion ? (
                  <div className="mt-0.5 text-sky-100">
                    FX: 1 {input.conversion.fromCurrency} × {input.conversion.rate} = {input.conversion.toCurrency}
                    {` · rate date ${formatResearchDate(input.conversion.asOf)} · ${input.conversion.sourceId}`}
                  </div>
                ) : null}
                {input.transformation ? <div className="mt-0.5">Method: {input.transformation}</div> : null}
                {input.sourceIds.length ? (
                  <ul className="mt-0.5">
                    {input.sourceIds.map((sourceId) => {
                      const source = sourceById.get(sourceId);
                      return (
                        <li key={sourceId} className="break-all">
                          {source?.label ?? sourceId} · source as of{" "}
                          {formatResearchDateTime(source?.asOf ?? source?.retrievedAt ?? input.asOf)}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="mt-0.5">No source reference available</div>
                )}
              </li>
            );
          })}
        </ul>
      </dd>
    </div>
  );
}

export default function ResearchValuationPage({ params }: { params: Promise<{ securityId: string }> }) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
      <ValuationContent params={params} />
    </Suspense>
  );
}

async function ValuationContent({ params }: { params: Promise<{ securityId: string }> }) {
  const { securityId } = await params;
  const [overview, metrics] = await Promise.all([
    equityResearchReads.overview(securityId),
    equityResearchReads.metrics(securityId),
  ]);
  const applicability = issuerApplicability({
    sic: overview.data.security.issuer?.sic ?? null,
    filingRegime: overview.data.security.issuer?.filingRegime ?? "unknown",
    securityType: overview.data.security.securityType,
  });
  const valuation = metrics.data.filter(
    (metric) => valuationKeys.has(metric.key) && equityMetricApplicable(applicability, metric.key),
  );
  const sourceById = new Map(metrics.meta.sources.map((source) => [source.id, source]));
  const inputs = valuationInputKeys.flatMap((key) => {
    const metric = metrics.data.find((candidate) => candidate.key === key);
    return metric ? [metric] : [];
  });
  return (
    <div className="space-y-4">
      <section className="border-primary/20 bg-primary/[0.035] rounded-xl border p-4">
        <div className="flex items-center gap-2">
          <Calculator className="text-primary size-4" />
          <h2 className="text-sm font-semibold">Valuation semantics</h2>
        </div>
        <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
          Issuer valuation uses the RHJ underlying/reference input and a compatible issuer/share-class shares fact.
          Stock Token supply, DEX FDV, token market price, and token multiplier are never substituted for issuer shares
          or market capitalization.
        </p>
        <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
          <div className="border-border/45 rounded-lg border p-3">
            <dt className="text-muted-foreground">Valuation price input</dt>
            <dd className="mt-1 font-mono">
              {overview.data.prices.valuationInput.value ?? "Unavailable"}{" "}
              {overview.data.prices.valuationInput.currency ?? ""}
            </dd>
            <dd className="text-muted-foreground mt-1">
              As of {formatResearchDate(overview.data.prices.valuationInput.asOf)}
            </dd>
          </div>
          <div className="border-border/45 rounded-lg border p-3">
            <dt className="text-muted-foreground">Price source</dt>
            <dd className="mt-1 break-all">{overview.data.prices.valuationInput.sourceRef ?? "Unavailable"}</dd>
          </div>
          <div className="border-border/45 rounded-lg border p-3">
            <dt className="text-muted-foreground">Unavailable reason</dt>
            <dd className="mt-1">
              {overview.data.prices.valuationInput.reasonUnavailable?.replaceAll("_", " ") ??
                "All required price inputs present"}
            </dd>
          </div>
        </dl>
      </section>
      <section className="border-border/55 bg-card/35 rounded-xl border p-4" aria-labelledby="valuation-inputs-heading">
        <h2 id="valuation-inputs-heading" className="text-sm font-semibold">
          Current formula inputs and evidence
        </h2>
        <p className="text-muted-foreground mt-1 text-xs">
          Only compatible inputs are used by each multiple; a listed value can still be rejected by share-class, age,
          currency, or applicability policy.
        </p>
        {inputs.length ? (
          <dl className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {inputs.map((metric) => (
              <div key={metric.key} className="border-border/45 bg-background/30 rounded-lg border p-3">
                <dt className="text-muted-foreground text-[0.68rem] uppercase tracking-[0.06em]">{metric.label}</dt>
                <dd className="mt-1 font-mono text-sm">{metricDisplay(metric)}</dd>
                <dd className="text-muted-foreground mt-1 text-[0.65rem]">
                  Period {metric.periodEnd ?? "unavailable"} · {metric.periodicity ?? "unknown"}
                </dd>
                <dd className="text-muted-foreground mt-1 text-[0.65rem]">
                  {metric.sourceIds.length
                    ? metric.sourceIds.map((sourceId) => {
                        const source = sourceById.get(sourceId);
                        return (
                          <span key={sourceId} className="block break-all">
                            {source?.label ?? sourceId} ·{" "}
                            {formatResearchDate(source?.asOf ?? source?.retrievedAt ?? null)}
                          </span>
                        );
                      })
                    : "No source reference"}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-muted-foreground mt-3 text-xs">No compatible statement/share inputs are indexed.</p>
        )}
      </section>
      <section aria-labelledby="valuation-metrics-heading">
        <h2 id="valuation-metrics-heading" className="mb-2 px-1 text-sm font-semibold">
          Defensible current multiples
        </h2>
        {valuation.length === 0 ? (
          <div className="border-border/55 rounded-xl border border-dashed p-12 text-center">
            <CircleSlash className="text-muted-foreground mx-auto size-6" />
            <h3 className="mt-3 text-sm font-semibold">Valuation unavailable</h3>
            <p className="text-muted-foreground mt-1 text-xs">
              Required price, share-class, currency, or compatible financial inputs are missing for this security.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {valuation.map((metric) => (
              <article key={metric.key} className="border-border/55 bg-card/40 rounded-xl border p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-[0.08em]">{metric.label}</h3>
                    <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">{metricDisplay(metric)}</div>
                  </div>
                  {metric.qualityFlags.length ? (
                    <ShieldAlert className="size-4 text-amber-200" aria-label="Quality flags present" />
                  ) : null}
                </div>
                <dl className="text-muted-foreground mt-4 space-y-2 text-[0.68rem]">
                  <div>
                    <dt className="text-foreground inline font-medium">Formula: </dt>
                    <dd className="inline">{metric.formula ?? "Direct normalized input"}</dd>
                  </div>
                  <div>
                    <dt className="text-foreground inline font-medium">Period: </dt>
                    <dd className="inline">
                      {metric.periodEnd ?? "Current snapshot"}
                      {metric.periodicity ? ` · ${metric.periodicity}` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-foreground inline font-medium">Sources: </dt>
                    <dd className="inline break-all">{metric.sourceIds.join(", ") || "Unavailable"}</dd>
                  </div>
                  <div>
                    <dt className="text-foreground inline font-medium">Quality: </dt>
                    <dd className="inline">{metric.qualityFlags.join(", ") || "No flags"}</dd>
                  </div>
                  {metric.unavailableReason ? (
                    <div className="text-amber-100">
                      <dt className="inline font-medium">Unavailable: </dt>
                      <dd className="inline">{metric.unavailableReason.replaceAll("_", " ")}</dd>
                    </div>
                  ) : null}
                  <ValuationCalculationInputs inputs={metric.inputs ?? []} sourceById={sourceById} />
                </dl>
              </article>
            ))}
          </div>
        )}
      </section>
      <p className="text-muted-foreground px-1 text-[0.68rem]">
        No historical P/E or issuer-market-cap chart is shown because the baseline does not include an approved
        historical underlying-equity price series. No analyst target, consensus, or forecast is synthesized.
      </p>
    </div>
  );
}
