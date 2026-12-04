import type { EquityPeriodicity } from "@robinhood-agent/shared";
import { durationKind } from "../domain/periods.js";
import type { XbrlFactCandidate } from "./candidate-selection.js";

export function factPeriodicity(fact: XbrlFactCandidate): EquityPeriodicity | null {
  const kind = durationKind({ start: fact.periodStart, end: fact.periodEnd, instant: fact.instant });
  if (kind === "instant") return "instant";
  // Duration is authoritative. A 10-K can carry a three-month Q4 fact whose
  // SEC fiscal-period code is FY; treating every FY-coded fact as annual would
  // duplicate the annual value and corrupt TTM calculations.
  if (kind === "annual") return "annual";
  if (kind === "quarter") return "quarter";
  if (kind === "other" && fact.fiscalPeriod === "FY") return "annual";
  return null;
}

