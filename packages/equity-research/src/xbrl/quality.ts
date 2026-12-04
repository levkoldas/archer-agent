import type { EquityQualityFlag } from "@robinhood-agent/shared";

export function normalizeQualityFlags(values: readonly string[]): EquityQualityFlag[] {
  const allowed = new Set<EquityQualityFlag>([
    "concept_fallback", "period_derived", "ytd_difference", "q4_derived", "restated", "unit_mismatch",
    "currency_conversion", "stale_quote", "stale_shares", "share_class_uncertain", "adr_ratio_uncertain",
    "specialized_issuer_partial", "source_conflict", "insufficient_history",
  ]);
  return [...new Set(values)].filter((value): value is EquityQualityFlag => allowed.has(value as EquityQualityFlag));
}

export function confidenceForFlags(flags: readonly EquityQualityFlag[]): number {
  const penalty: Partial<Record<EquityQualityFlag, number>> = {
    concept_fallback: 0.05,
    period_derived: 0.08,
    unit_mismatch: 0.4,
    source_conflict: 0.35,
    share_class_uncertain: 0.5,
    adr_ratio_uncertain: 0.5,
  };
  return Math.max(0, flags.reduce((confidence, flag) => confidence - (penalty[flag] ?? 0), 1));
}
