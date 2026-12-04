import { randomUUID } from "node:crypto";
import { Decimal } from "decimal.js";
import type { EquityFinancialObservation, EquityMetricKey } from "@robinhood-agent/shared";
import type { FinancialObservationUpsert, XbrlFactUpsert } from "../ports/repositories.js";
import { canonicalMetricRegistry, CONCEPT_REGISTRY_VERSION } from "../xbrl/concept-registry.js";
import { selectFactCandidates, type XbrlFactCandidate } from "../xbrl/candidate-selection.js";
import { factPeriodicity } from "../xbrl/period-normalization.js";
import { deriveStandaloneQuarters, type QuarterDerivationInput } from "../xbrl/quarter-derivation.js";
import { confidenceForFlags, normalizeQualityFlags } from "../xbrl/quality.js";
import type { NormalizationDiagnostic } from "../xbrl/diagnostics.js";
import type { IssuerApplicability } from "../metrics/applicability.js";
import { SEC_COMPANY_FACTS_SCHEMA_VERSION } from "../providers/sec/types.js";
import { durationKind, jointFilingDate } from "../domain/periods.js";

export const NORMALIZER_VERSION = `normalizer:${SEC_COMPANY_FACTS_SCHEMA_VERSION}:${CONCEPT_REGISTRY_VERSION}:period-selection.6`;

function currencyFromFactUnit(unit: string): string | null {
  const match = /^([A-Z]{3})(?:\s*\/\s*shares)?$/i.exec(unit);
  return match?.[1]?.toUpperCase() ?? null;
}

function fiscalYearForPeriodEnd(
  periodEnd: string,
  fiscalYearEnd: string | null,
  reportedFiscalYear: number | null,
): number | null {
  const periodDate = new Date(`${periodEnd}T00:00:00.000Z`);
  if (!Number.isFinite(periodDate.getTime())) return reportedFiscalYear;
  const periodYear = periodDate.getUTCFullYear();
  if (!fiscalYearEnd || !/^\d{4}$/.test(fiscalYearEnd)) return reportedFiscalYear ?? periodYear;
  const month = Number(fiscalYearEnd.slice(0, 2));
  const day = Number(fiscalYearEnd.slice(2, 4));
  if (month < 1 || month > 12 || day < 1 || day > 31) return reportedFiscalYear ?? periodYear;
  const nominalEnd = new Date(Date.UTC(periodYear, month - 1, day));
  if (nominalEnd.getUTCMonth() !== month - 1 || nominalEnd.getUTCDate() !== day)
    return reportedFiscalYear ?? periodYear;
  nominalEnd.setUTCDate(nominalEnd.getUTCDate() + 45);
  // A late 52/53-week fiscal close can fall in January but still belong to
  // the prior December fiscal year. Apply the same grace at both boundaries.
  const priorNominalEnd = new Date(Date.UTC(periodYear - 1, month - 1, day + 45));
  if (periodDate <= priorNominalEnd) return periodYear - 1;
  return periodDate > nominalEnd ? periodYear + 1 : periodYear;
}

function fiscalQuarterForPeriodEnd(periodEnd: string, fiscalYearEnd: string | null): string | null {
  if (!fiscalYearEnd || !/^\d{4}$/.test(fiscalYearEnd)) return null;
  const fiscalEndMonth = Number(fiscalYearEnd.slice(0, 2));
  const periodDate = new Date(`${periodEnd}T00:00:00.000Z`);
  if (fiscalEndMonth < 1 || fiscalEndMonth > 12 || !Number.isFinite(periodDate.getTime())) return null;
  const monthOffset = (periodDate.getUTCMonth() + 1 - fiscalEndMonth + 12) % 12;
  return `Q${Math.round(monthOffset / 3) % 4 || 4}`;
}

function fiscalPeriodForFact(fact: XbrlFactUpsert, fiscalYearEnd: string | null): string | null {
  const kind = durationKind({ start: fact.periodStart, end: fact.periodEnd, instant: fact.instant });
  if (kind === "annual") return "FY";
  if (kind === "half") return "Q2";
  if (kind === "nine_month") return "Q3";
  if (kind === "quarter") return fiscalQuarterForPeriodEnd(fact.periodEnd, fiscalYearEnd) ?? fact.fiscalPeriod;
  return fact.fiscalPeriod;
}

function toCandidate(fact: XbrlFactUpsert): XbrlFactCandidate {
  return {
    taxonomy: fact.taxonomy,
    concept: fact.concept,
    value: fact.value,
    unit: fact.unit,
    periodStart: fact.periodStart,
    periodEnd: fact.periodEnd,
    instant: fact.instant,
    fiscalYear: fact.fiscalYear,
    fiscalPeriod: fact.fiscalPeriod,
    form: fact.form,
    frame: fact.frame,
    accessionNumber: fact.accessionNumber,
    filedDate: fact.filedDate,
    segment: fact.segment,
  };
}

function observationFromFact(
  key: EquityMetricKey,
  fact: XbrlFactUpsert,
  signPolicy: "as_filed" | "cash_outflow_positive" | "custom",
  conceptFallback: boolean,
  selectionFlags: readonly string[],
  fiscalYearEnd: string | null,
): QuarterDerivationInput {
  const flags = normalizeQualityFlags([
    ...fact.qualityFlags,
    ...selectionFlags,
    ...(conceptFallback ? ["concept_fallback"] : []),
    ...(fact.form?.endsWith("/A") ? ["restated"] : []),
  ]);
  const value =
    signPolicy === "cash_outflow_positive"
      ? new Decimal(fact.value).abs().toFixed()
      : new Decimal(fact.value).toFixed();
  const periodicity = factPeriodicity(toCandidate(fact)) ?? "quarter";
  const fiscalPeriod = fiscalPeriodForFact(fact, fiscalYearEnd);
  const accession = fact.accessionNumber && /^\d{18}$/.test(fact.accessionNumber) ? fact.accessionNumber : null;
  return {
    id: randomUUID(),
    conceptKey: `${fact.taxonomy}:${fact.concept}`,
    metricKey: key,
    periodStart: fact.periodStart,
    periodEnd: fact.periodEnd,
    fiscalYear: fiscalYearForPeriodEnd(fact.periodEnd, fiscalYearEnd, fact.fiscalYear),
    fiscalPeriod,
    periodicity,
    value,
    unit: fact.unit,
    currency: currencyFromFactUnit(fact.unit),
    derivation: "direct",
    sourceIds: [accession ? `sec-filing:${accession}` : `sec-companyfacts:${fact.sourcePayloadHash.slice(0, 16)}`],
    accessionNumbers: accession ? [accession] : [],
    qualityFlags: flags,
    confidence: confidenceForFlags(flags),
    restated: flags.includes("restated"),
    filedAt: fact.filedDate,
  };
}

function derivationInput(observation: EquityFinancialObservation): FinancialObservationUpsert {
  return {
    issuerId: "",
    metricKey: observation.metricKey,
    periodStart: observation.periodStart,
    periodEnd: observation.periodEnd,
    fiscalYear: observation.fiscalYear,
    fiscalPeriod: observation.fiscalPeriod,
    periodicity: observation.periodicity,
    value: observation.value,
    unit: observation.unit,
    currency: observation.currency,
    derivation: observation.derivation,
    sourceIds: observation.sourceIds,
    accessionNumbers: observation.accessionNumbers,
    qualityFlags: observation.qualityFlags,
    confidence: observation.confidence,
    filedAt: observation.filedAt,
    normalizerVersion: NORMALIZER_VERSION,
    current: true,
  };
}

function deriveGrossProfit(observations: readonly EquityFinancialObservation[]): EquityFinancialObservation[] {
  const existing = new Set(
    observations
      .filter((row) => row.metricKey === "gross_profit")
      .map((row) => `${row.periodicity}:${row.periodStart ?? "instant"}:${row.periodEnd}:${row.unit}`),
  );
  const revenue = observations.filter((row) => row.metricKey === "revenue");
  const cost = new Map(
    observations
      .filter((row) => row.metricKey === "cost_of_revenue")
      .map((row) => [`${row.periodicity}:${row.periodStart ?? "instant"}:${row.periodEnd}:${row.unit}`, row]),
  );
  const derived: EquityFinancialObservation[] = [];
  for (const revenueRow of revenue) {
    const key = `${revenueRow.periodicity}:${revenueRow.periodStart ?? "instant"}:${revenueRow.periodEnd}:${revenueRow.unit}`;
    const costRow = cost.get(key);
    if (!costRow || existing.has(key) || revenueRow.currency !== costRow.currency) continue;
    if (revenueRow.qualityFlags.includes("source_conflict") || costRow.qualityFlags.includes("source_conflict"))
      continue;
    derived.push({
      ...revenueRow,
      id: randomUUID(),
      metricKey: "gross_profit",
      value: new Decimal(revenueRow.value).minus(costRow.value).toFixed(),
      derivation: "sum",
      sourceIds: [...new Set([...revenueRow.sourceIds, ...costRow.sourceIds])],
      accessionNumbers: [...new Set([...revenueRow.accessionNumbers, ...costRow.accessionNumbers])],
      qualityFlags: normalizeQualityFlags([...revenueRow.qualityFlags, ...costRow.qualityFlags, "period_derived"]),
      confidence: Math.min(revenueRow.confidence, costRow.confidence) * 0.95,
      filedAt: jointFilingDate(revenueRow.filedAt, costRow.filedAt),
    });
  }
  return derived;
}

function deriveFreeCashFlow(observations: readonly EquityFinancialObservation[]): EquityFinancialObservation[] {
  const existing = new Set(
    observations
      .filter((row) => row.metricKey === "free_cash_flow")
      .map((row) => `${row.periodicity}:${row.periodStart ?? "instant"}:${row.periodEnd}:${row.unit}`),
  );
  const operatingCashFlow = observations.filter((row) => row.metricKey === "operating_cash_flow");
  const capitalExpenditure = new Map(
    observations
      .filter((row) => row.metricKey === "capital_expenditure")
      .map((row) => [`${row.periodicity}:${row.periodStart ?? "instant"}:${row.periodEnd}:${row.unit}`, row]),
  );
  const derived: EquityFinancialObservation[] = [];
  for (const cashFlow of operatingCashFlow) {
    const key = `${cashFlow.periodicity}:${cashFlow.periodStart ?? "instant"}:${cashFlow.periodEnd}:${cashFlow.unit}`;
    const capex = capitalExpenditure.get(key);
    if (!capex || existing.has(key) || cashFlow.currency !== capex.currency) continue;
    if (cashFlow.qualityFlags.includes("source_conflict") || capex.qualityFlags.includes("source_conflict")) continue;
    derived.push({
      ...cashFlow,
      id: randomUUID(),
      metricKey: "free_cash_flow",
      value: new Decimal(cashFlow.value).minus(capex.value).toFixed(),
      derivation: "sum",
      sourceIds: [...new Set([...cashFlow.sourceIds, ...capex.sourceIds])],
      accessionNumbers: [...new Set([...cashFlow.accessionNumbers, ...capex.accessionNumbers])],
      qualityFlags: [...new Set([...cashFlow.qualityFlags, ...capex.qualityFlags])],
      confidence: Math.min(cashFlow.confidence, capex.confidence) * 0.98,
      filedAt: jointFilingDate(cashFlow.filedAt, capex.filedAt),
    });
  }
  return derived;
}

export function normalizeFinancialFacts(
  issuerId: string,
  facts: readonly XbrlFactUpsert[],
  profile: IssuerApplicability = "industrial",
  fiscalYearEnd: string | null = null,
): { observations: FinancialObservationUpsert[]; diagnostics: NormalizationDiagnostic[] } {
  const all: QuarterDerivationInput[] = [];
  const diagnostics: NormalizationDiagnostic[] = [];
  for (const definition of canonicalMetricRegistry) {
    if (profile === "fund" || profile === "private" || !definition.applicability.includes(profile)) continue;
    // Concept membership per definition was previously `facts.filter(concepts.some(...))`
    // — O(facts × concepts) per definition. A Set lookup keeps the same
    // fact order and uniqueness with O(facts).
    const conceptIndexByKey = new Map<string, number>();
    definition.concepts.forEach((concept, index) => {
      const key = `${concept.taxonomy}:${concept.name}`;
      if (!conceptIndexByKey.has(key)) conceptIndexByKey.set(key, index);
    });
    const relevant: XbrlFactUpsert[] = [];
    for (const fact of facts) {
      if (conceptIndexByKey.has(`${fact.taxonomy}:${fact.concept}`)) relevant.push(fact);
    }
    const candidatePairs = relevant.map((fact) => ({ fact, candidate: toCandidate(fact) }));
    const factByCandidate = new Map(candidatePairs.map(({ fact, candidate }) => [candidate, fact]));
    const selection = selectFactCandidates(
      definition,
      candidatePairs.map(({ candidate }) => candidate),
    );
    const selected = new Set(selection.selected);
    diagnostics.push(
      ...selection.diagnostics.map((decision) => ({
        metricKey: definition.key,
        candidate: decision.fact,
        score: decision.score,
        selected: selected.has(decision.fact),
        qualityFlags: decision.qualityFlags,
        rejectedReasons: selected.has(decision.fact)
          ? []
          : decision.rejectedReasons.length > 0
            ? decision.rejectedReasons
            : ["lower_scored_duplicate"],
      })),
    );
    const decisionByFact = new Map(selection.diagnostics.map((decision) => [decision.fact, decision]));
    for (const selected of selection.selected) {
      const source = factByCandidate.get(selected);
      if (!source) continue;
      const conceptIndex = conceptIndexByKey.get(`${source.taxonomy}:${source.concept}`) ?? -1;
      const selectedDecision = decisionByFact.get(selected);
      all.push(
        observationFromFact(
          definition.key,
          source,
          definition.signPolicy,
          conceptIndex > 0,
          selectedDecision?.qualityFlags ?? [],
          fiscalYearEnd,
        ),
      );
    }
  }
  const direct = all.filter((row) => {
    if (row.periodicity === "instant" || row.periodicity === "annual") return true;
    if (row.fiscalPeriod === "Q1") return true;
    if (!row.periodStart) return false;
    const days = (Date.parse(`${row.periodEnd}T00:00:00Z`) - Date.parse(`${row.periodStart}T00:00:00Z`)) / 86_400_000;
    return days <= 120;
  });
  const derivedQuarters = deriveStandaloneQuarters(all);
  const combined: EquityFinancialObservation[] = [...direct, ...derivedQuarters];
  combined.push(...deriveGrossProfit(combined));
  combined.push(...deriveFreeCashFlow(combined));
  const unique = new Map<string, EquityFinancialObservation>();
  for (const row of combined) {
    const key = `${row.metricKey}:${row.periodicity}:${row.periodEnd}:${row.unit}`;
    const current = unique.get(key);
    if (
      !current ||
      row.confidence > current.confidence ||
      (row.confidence === current.confidence && (row.filedAt ?? "") > (current.filedAt ?? ""))
    )
      unique.set(key, row);
  }
  return {
    observations: [...unique.values()].map((row) => ({ ...derivationInput(row), issuerId })),
    diagnostics,
  };
}
