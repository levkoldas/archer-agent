type FactPeriod = { start: string | null; end: string; instant: boolean };

function daysInclusive(start: string, end: string): number {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  return Math.round((endMs - startMs) / 86_400_000) + 1;
}

export function durationKind(period: FactPeriod): "instant" | "quarter" | "half" | "nine_month" | "annual" | "other" {
  if (period.instant || !period.start) return "instant";
  const days = daysInclusive(period.start, period.end);
  if (days >= 70 && days <= 120) return "quarter";
  if (days >= 150 && days <= 220) return "half";
  if (days >= 240 && days <= 310) return "nine_month";
  if (days >= 330 && days <= 400) return "annual";
  return "other";
}

/** A calculation is only traceable to a filing date when both inputs are. */
export function jointFilingDate(left: string | null, right: string | null): string | null {
  if (left === null || right === null) return null;
  return left > right ? left : right;
}

