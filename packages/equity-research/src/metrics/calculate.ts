import { Decimal } from "decimal.js";
import type { EquityMetricKey, EquityQualityFlag, SourcedMetric } from "@robinhood-agent/shared";

export type MetricInput = {
  value: string | null;
  sourceIds: string[];
  periodEnd: string | null;
  unit: string | null;
  currency: string | null;
  qualityFlags: EquityQualityFlag[];
};

function unavailableFromInputs(
  key: EquityMetricKey,
  label: string,
  formula: string,
  reason: string,
  values: readonly (MetricInput | undefined)[],
  extraFlags: EquityQualityFlag[] = [],
): SourcedMetric {
  const present = values.filter((value): value is MetricInput => Boolean(value));
  return {
    key,
    label,
    value: null,
    unit: null,
    currency: null,
    periodicity: "ttm",
    periodEnd:
      present
        .map((value) => value.periodEnd ?? "")
        .sort()
        .at(-1) || null,
    sourceIds: [...new Set(present.flatMap((value) => value.sourceIds))],
    qualityFlags: [...new Set([...present.flatMap((value) => value.qualityFlags), ...extraFlags])],
    formula,
    unavailableReason: reason,
  };
}

export function ratioMetric(
  key: EquityMetricKey,
  label: string,
  numerator: MetricInput | undefined,
  denominator: MetricInput | undefined,
  formula: string,
  options: { denominatorMustBePositive?: boolean } = {},
): SourcedMetric {
  if (!numerator?.value || !denominator?.value)
    return unavailableFromInputs(key, label, formula, "missing_input", [numerator, denominator]);
  const divisor = new Decimal(denominator.value);
  if (divisor.isZero()) return unavailableFromInputs(key, label, formula, "zero_denominator", [numerator, denominator]);
  if (options.denominatorMustBePositive && !divisor.isPositive())
    return unavailableFromInputs(key, label, formula, "non_positive_denominator", [numerator, denominator]);
  if (numerator.unit && denominator.unit && numerator.unit !== denominator.unit) {
    return unavailableFromInputs(key, label, formula, "unit_mismatch", [numerator, denominator], ["unit_mismatch"]);
  }
  if (numerator.currency && denominator.currency && numerator.currency !== denominator.currency) {
    return unavailableFromInputs(key, label, formula, "currency_mismatch", [numerator, denominator]);
  }
  return {
    key,
    label,
    value: new Decimal(numerator.value).div(divisor).toFixed(),
    unit: "ratio",
    currency: null,
    periodicity: "ttm",
    periodEnd: numerator.periodEnd,
    sourceIds: [...new Set([...numerator.sourceIds, ...denominator.sourceIds])],
    qualityFlags: [...new Set([...numerator.qualityFlags, ...denominator.qualityFlags])],
    formula,
    unavailableReason: null,
  };
}

export function sumMetric(
  key: EquityMetricKey,
  label: string,
  values: readonly MetricInput[],
  formula: string,
): SourcedMetric {
  if (values.length === 0 || values.some((input) => input.value === null))
    return unavailableFromInputs(key, label, formula, "missing_input", values);
  const currencies = new Set(values.map((input) => input.currency).filter(Boolean));
  if (currencies.size > 1) return unavailableFromInputs(key, label, formula, "currency_mismatch", values);
  const units = new Set(values.map((input) => input.unit).filter(Boolean));
  if (units.size > 1) return unavailableFromInputs(key, label, formula, "unit_mismatch", values, ["unit_mismatch"]);
  return {
    key,
    label,
    value: values.reduce((total, input) => total.plus(input.value as string), new Decimal(0)).toFixed(),
    unit: values[0]?.unit ?? null,
    currency: values[0]?.currency ?? null,
    periodicity: "ttm",
    periodEnd:
      values
        .map((input) => input.periodEnd ?? "")
        .sort()
        .at(-1) || null,
    sourceIds: [...new Set(values.flatMap((input) => input.sourceIds))],
    qualityFlags: [...new Set(values.flatMap((input) => input.qualityFlags))],
    formula,
    unavailableReason: null,
  };
}

export function growthMetric(
  key: "revenue_growth_yoy" | "revenue_growth_quarter_yoy" | "revenue_growth_annual_yoy",
  label: string,
  current: MetricInput | undefined,
  prior: MetricInput | undefined,
  formula: string,
): SourcedMetric {
  const base = ratioMetric(key, label, current, prior, formula, { denominatorMustBePositive: true });
  return base.value === null ? base : { ...base, value: new Decimal(base.value).minus(1).toFixed() };
}
