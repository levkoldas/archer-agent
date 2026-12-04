import { Decimal } from "decimal.js";
import type { EquityFinancialObservation } from "@robinhood-agent/shared";
import { durationKind, jointFilingDate } from "../domain/periods.js";
import { normalizeQualityFlags } from "./quality.js";

type DerivedObservation = EquityFinancialObservation;
export type QuarterDerivationInput = EquityFinancialObservation & { conceptKey: string };

type ComparableObservation = Pick<QuarterDerivationInput, "qualityFlags">;

function compatible(a: ComparableObservation, b: ComparableObservation): boolean {
  const aRestated = a.qualityFlags.includes("restated");
  const bRestated = b.qualityFlags.includes("restated");
  return (
    // Metric, concept, fiscal year, unit, and currency match within the group.
    aRestated === bRestated &&
    !a.qualityFlags.includes("source_conflict") &&
    !b.qualityFlags.includes("source_conflict")
  );
}

function nextDate(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function selectDuration(
  rows: readonly EquityFinancialObservation[],
  fiscalPeriod: string,
  kind: "quarter" | "half" | "nine_month" | "annual",
): EquityFinancialObservation | null {
  return (
    rows
      .filter(
        (row) =>
          row.fiscalPeriod === fiscalPeriod &&
          durationKind({
            start: row.periodStart,
            end: row.periodEnd,
            instant: false,
          }) === kind,
      )
      .sort(
        (left, right) => (right.filedAt ?? "").localeCompare(left.filedAt ?? "") || right.confidence - left.confidence,
      )[0] ?? null
  );
}

function derive(
  later: EquityFinancialObservation,
  earlier: EquityFinancialObservation,
  fiscalPeriod: "Q2" | "Q3" | "Q4",
): DerivedObservation | null {
  if (
    !compatible(later, earlier) ||
    !later.periodStart ||
    !earlier.periodStart ||
    later.periodStart !== earlier.periodStart
  )
    return null;
  if (later.periodEnd <= earlier.periodEnd) return null;
  const standaloneDays =
    (Date.parse(`${later.periodEnd}T00:00:00Z`) - Date.parse(`${earlier.periodEnd}T00:00:00Z`)) / 86_400_000;
  if (standaloneDays < 70 || standaloneDays > 120) return null;
  return {
    id: later.id,
    metricKey: later.metricKey,
    periodStart: nextDate(earlier.periodEnd),
    periodEnd: later.periodEnd,
    fiscalYear: later.fiscalYear,
    fiscalPeriod,
    periodicity: "quarter",
    value: new Decimal(later.value).minus(earlier.value).toFixed(),
    unit: later.unit,
    currency: later.currency,
    derivation: "ytd_difference",
    sourceIds: [...new Set([...later.sourceIds, ...earlier.sourceIds])],
    accessionNumbers: [...new Set([...later.accessionNumbers, ...earlier.accessionNumbers])],
    qualityFlags: normalizeQualityFlags([
      ...later.qualityFlags,
      ...earlier.qualityFlags,
      "period_derived",
      "ytd_difference",
      ...(fiscalPeriod === "Q4" ? ["q4_derived"] : []),
    ]),
    confidence: Math.min(later.confidence, earlier.confidence) * (fiscalPeriod === "Q4" ? 0.9 : 0.95),
    restated: later.restated || earlier.restated,
    filedAt: jointFilingDate(later.filedAt, earlier.filedAt),
  };
}

export function deriveStandaloneQuarters(input: readonly QuarterDerivationInput[]): DerivedObservation[] {
  const output: DerivedObservation[] = [];
  const groups = new Map<string, EquityFinancialObservation[]>();
  for (const observation of input) {
    // EPS and weighted-average share counts are not sums over time.
    if (
      observation.periodicity === "instant" ||
      observation.fiscalYear === null ||
      observation.unit !== observation.currency
    )
      continue;
    const key = `${observation.metricKey}:${observation.conceptKey}:${observation.fiscalYear}:${observation.unit}`;
    const arr = groups.get(key) ?? [];
    arr.push(observation);
    groups.set(key, arr);
  }
  for (const observations of groups.values()) {
    const q1 = selectDuration(observations, "Q1", "quarter");
    const q2Ytd = selectDuration(observations, "Q2", "half");
    const q3Ytd = selectDuration(observations, "Q3", "nine_month");
    const annual = selectDuration(observations, "FY", "annual");
    const q2 = q1 && q2Ytd ? derive(q2Ytd, q1, "Q2") : null;
    if (q2) output.push(q2);
    const q3 = q2Ytd && q3Ytd ? derive(q3Ytd, q2Ytd, "Q3") : null;
    if (q3) output.push(q3);
    const q4 = q3Ytd && annual ? derive(annual, q3Ytd, "Q4") : null;
    if (q4) output.push(q4);
  }
  return output;
}
