import { Decimal } from "decimal.js";
import type { CanonicalMetricDefinition } from "./concept-registry.js";
import { durationKind } from "../domain/periods.js";

export type XbrlFactCandidate = {
  id?: string;
  taxonomy: string;
  concept: string;
  value: string;
  unit: string;
  periodStart: string | null;
  periodEnd: string;
  instant: boolean;
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  form: string | null;
  frame: string | null;
  accessionNumber: string | null;
  filedDate: string | null;
  segment: Record<string, unknown> | null;
};

type CandidateDecision = {
  fact: XbrlFactCandidate;
  conceptIndex: number;
  score: number;
  qualityFlags: string[];
  rejectedReasons: string[];
};

function validIsoDate(value: string | null): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function periodFiscalAlignment(fact: XbrlFactCandidate): { aligned: boolean; known: boolean } {
  if (fact.instant) return { aligned: true, known: fact.fiscalPeriod !== null };
  const kind = durationKind({ start: fact.periodStart, end: fact.periodEnd, instant: false });
  const period = fact.fiscalPeriod?.toUpperCase() ?? null;
  if (!period) return { aligned: true, known: false };
  if (kind === "annual") return { aligned: period === "FY", known: true };
  if (kind === "half") return { aligned: period === "Q2", known: true };
  if (kind === "nine_month") return { aligned: period === "Q3", known: true };
  if (kind === "quarter") {
    // SEC Company Facts labels a standalone Q4 disclosed in a 10-K as FY.
    return { aligned: /^(?:Q[1-4]|FY)$/.test(period), known: true };
  }
  return { aligned: false, known: true };
}

function formPeriodAlignment(fact: XbrlFactCandidate): boolean {
  if (fact.instant || !fact.form) return true;
  const baseForm = fact.form.replace(/\/A$/, "");
  const kind = durationKind({ start: fact.periodStart, end: fact.periodEnd, instant: false });
  if (kind === "annual") return ["10-K", "20-F", "40-F"].includes(baseForm);
  if (kind === "half" || kind === "nine_month") return baseForm === "10-Q";
  // Annual reports can include an explicitly reported standalone fourth
  // quarter. SEC labels that context FY even though its duration is roughly
  // three months; accept the analogous foreign-issuer annual forms as well.
  if (kind === "quarter") return ["10-Q", "10-K", "20-F", "40-F"].includes(baseForm);
  return false;
}

function framePeriodAlignment(fact: XbrlFactCandidate): boolean {
  if (!fact.frame) return true;
  if (fact.instant) return /^CY\d{4}(?:Q[1-4])?I$/.test(fact.frame);
  const kind = durationKind({ start: fact.periodStart, end: fact.periodEnd, instant: false });
  if (kind === "annual") return /^CY\d{4}$/.test(fact.frame);
  if (kind === "quarter") return /^CY\d{4}Q[1-4]$/.test(fact.frame);
  // SEC does not normally assign frames to YTD duration facts.
  return false;
}

function decimalEquals(left: string, right: string): boolean {
  try {
    return new Decimal(left).eq(right);
  } catch {
    return false;
  }
}

function decisionOrder(left: CandidateDecision, right: CandidateDecision): number {
  if (left.conceptIndex !== right.conceptIndex) return left.conceptIndex - right.conceptIndex;
  const filed = (right.fact.filedDate ?? "").localeCompare(left.fact.filedDate ?? "");
  if (filed !== 0) return filed;
  // Calendar frames and filing labels describe context, not the vintage of a fact.
  if (left.score !== right.score) return right.score - left.score;
  const amendment = Number(Boolean(right.fact.form?.endsWith("/A"))) - Number(Boolean(left.fact.form?.endsWith("/A")));
  if (amendment !== 0) return amendment;
  const accession = (right.fact.accessionNumber ?? "").localeCompare(left.fact.accessionNumber ?? "");
  if (accession !== 0) return accession;
  return left.fact.value.localeCompare(right.fact.value);
}

/** Registry currency units are templates, not a USD-only policy. SEC Company
 * Facts keys monetary units by ISO currency (and EPS by currency/share), so a
 * foreign issuer's EUR/GBP/etc. fact is structurally compatible and retains
 * its original currency for downstream explicit FX handling. */
function isAcceptedMetricUnit(acceptedUnits: readonly string[], unit: string): boolean {
  if (acceptedUnits.includes(unit)) return true;
  if (acceptedUnits.includes("USD") && /^[A-Z]{3}$/.test(unit)) return true;
  const acceptsCurrencyPerShare = acceptedUnits.some((candidate) => /^USD\s*\/\s*shares$/i.test(candidate));
  return acceptsCurrencyPerShare && /^[A-Z]{3}\s*\/\s*shares$/i.test(unit);
}

function validDecimal(value: string): boolean {
  try {
    return new Decimal(value).isFinite();
  } catch {
    return false;
  }
}

function scoreFactCandidate(definition: CanonicalMetricDefinition, fact: XbrlFactCandidate): CandidateDecision {
  const conceptIndex = definition.concepts.findIndex(
    (candidate) => candidate.taxonomy === fact.taxonomy && candidate.name === fact.concept,
  );
  const rejectedReasons: string[] = [];
  if (conceptIndex < 0) rejectedReasons.push("concept_not_allowlisted");
  if (!validDecimal(fact.value)) rejectedReasons.push("invalid_decimal");
  const unitAccepted = isAcceptedMetricUnit(definition.acceptedUnits, fact.unit);
  if (!unitAccepted) rejectedReasons.push("unit_mismatch");
  if (fact.form && !definition.forms.includes(fact.form)) rejectedReasons.push("form_not_supported");
  if (definition.periodType === "instant" && !fact.instant) rejectedReasons.push("duration_for_instant_metric");
  if (definition.periodType === "duration" && fact.instant) rejectedReasons.push("instant_for_duration_metric");
  if (fact.segment && Object.keys(fact.segment).length > 0) rejectedReasons.push("segment_ambiguous");
  const periodEndValid = validIsoDate(fact.periodEnd);
  if (!periodEndValid || (!fact.instant && !validIsoDate(fact.periodStart)))
    rejectedReasons.push("invalid_period_date");
  if (fact.filedDate && !validIsoDate(fact.filedDate)) rejectedReasons.push("invalid_filed_date");
  if (fact.filedDate && periodEndValid && fact.filedDate < fact.periodEnd)
    rejectedReasons.push("filed_before_period_end");
  const qualityFlags = [...(conceptIndex > 0 ? ["concept_fallback"] : []), ...(!unitAccepted ? ["unit_mismatch"] : [])];
  const kind = durationKind({ start: fact.periodStart, end: fact.periodEnd, instant: fact.instant });
  if (definition.periodType === "duration" && kind === "other") rejectedReasons.push("unsupported_duration");
  const fiscalAlignment = periodFiscalAlignment(fact);
  if (!fiscalAlignment.aligned) rejectedReasons.push("fiscal_period_mismatch");
  const formAligned = formPeriodAlignment(fact);
  if (!formAligned) rejectedReasons.push("form_period_mismatch");
  const frameAligned = framePeriodAlignment(fact);
  let score = 1_000 - Math.max(conceptIndex, 0) * 100;
  if (kind !== "other") score += 60;
  if (fiscalAlignment.aligned) score += fiscalAlignment.known ? 40 : 20;
  if (formAligned) score += 20;
  if (frameAligned && fact.frame) score += 5;
  if (fact.accessionNumber && /^\d{18}$/.test(fact.accessionNumber)) score += 5;
  if (fact.form?.endsWith("/A")) score += 1;
  score -= rejectedReasons.length * 100;
  return { fact, conceptIndex, score, qualityFlags, rejectedReasons };
}

export function selectFactCandidates(
  definition: CanonicalMetricDefinition,
  facts: readonly XbrlFactCandidate[],
): { selected: XbrlFactCandidate[]; diagnostics: CandidateDecision[] } {
  const diagnostics = facts.map((fact) => scoreFactCandidate(definition, fact));
  const groups = new Map<string, CandidateDecision[]>();
  for (const decision of diagnostics) {
    if (decision.rejectedReasons.length > 0) continue;
    const key = `${decision.fact.periodStart ?? "instant"}:${decision.fact.periodEnd}:${decision.fact.unit}`;
    const arr = groups.get(key) ?? [];
    arr.push(decision);
    groups.set(key, arr);
  }
  const selected: CandidateDecision[] = [];
  for (const candidates of groups.values()) {
    candidates.sort(decisionOrder);
    const winner = candidates[0];
    if (!winner) continue;
    const differentPriorVersion = candidates.some(
      (candidate) =>
        candidate !== winner &&
        candidate.fact.taxonomy === winner.fact.taxonomy &&
        candidate.fact.concept === winner.fact.concept &&
        Boolean(candidate.fact.filedDate) &&
        Boolean(winner.fact.filedDate) &&
        (candidate.fact.filedDate as string) < (winner.fact.filedDate as string) &&
        !decimalEquals(candidate.fact.value, winner.fact.value),
    );
    if (winner.fact.form?.endsWith("/A") || differentPriorVersion) winner.qualityFlags.push("restated");
    const sameVintageConflict = candidates.some(
      (candidate) =>
        candidate !== winner &&
        candidate.fact.filedDate === winner.fact.filedDate &&
        Math.abs(candidate.score - winner.score) < 100 &&
        !decimalEquals(candidate.fact.value, winner.fact.value),
    );
    if (sameVintageConflict) winner.qualityFlags.push("source_conflict");
    winner.qualityFlags = [...new Set(winner.qualityFlags)];
    selected.push(winner);
  }
  return {
    selected: selected.map((decision) => decision.fact),
    diagnostics,
  };
}
