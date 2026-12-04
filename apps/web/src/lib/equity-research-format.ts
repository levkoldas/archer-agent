import type { EquityCoverageTier, SourcedMetric } from "@robinhood-agent/shared";

const researchDateFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const researchDateTimeFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

// NumberFormat instances are expensive to construct; cache one per option set
// instead of allocating a fresh formatter per metric cell.
const numberFormatCache = new Map<string, Intl.NumberFormat>();
function cachedNumberFormat(opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(opts);
  let formatter = numberFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en", opts);
    numberFormatCache.set(key, formatter);
  }
  return formatter;
}

export function coverageLabel(value: EquityCoverageTier): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

export function formatResearchDate(value: string | null | undefined): string {
  if (!value) return "Unavailable";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unavailable";
  return researchDateFormatter.format(date);
}

export function formatResearchDateTime(value: string | null | undefined): string {
  if (!value) return "Unavailable";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Unavailable";
  return researchDateTimeFormatter.format(date);
}

export function formatResearchValue(
  value: string | null | undefined,
  options: { currency?: string | null; unit?: string | null; compact?: boolean } = {},
): string {
  if (value === null || value === undefined) return "—";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  if (options.currency && /^[A-Z]{3}$/.test(options.currency)) {
    return cachedNumberFormat({
      style: "currency",
      currency: options.currency,
      notation: options.compact ? "compact" : "standard",
      maximumFractionDigits: Math.abs(parsed) < 10 ? 2 : 0,
    }).format(parsed);
  }
  if (options.unit === "ratio" || options.unit === "percent") {
    return cachedNumberFormat({ style: "percent", maximumFractionDigits: 2 }).format(parsed);
  }
  return cachedNumberFormat({
    notation: options.compact ? "compact" : "standard",
    maximumFractionDigits: Math.abs(parsed) < 10 ? 3 : 1,
  }).format(parsed);
}

export function metricDisplay(metric: SourcedMetric): string {
  return formatResearchValue(metric.value, { currency: metric.currency, unit: metric.unit, compact: true });
}

function readableMetricStatus(value: string): string {
  return value.replaceAll("_", " ");
}

export function metricContext(metric: SourcedMetric): string {
  const reason = metric.value === null ? (metric.unavailableReason ?? "not available") : null;
  const statuses = [
    metric.periodicity ?? "not available",
    metric.periodEnd,
    ...(reason ? [readableMetricStatus(reason)] : []),
    ...metric.qualityFlags
      .filter((flag) => flag !== metric.unavailableReason)
      .map((flag) => readableMetricStatus(flag)),
  ].filter((status): status is string => Boolean(status));
  return [...new Set(statuses)].join(" · ");
}
