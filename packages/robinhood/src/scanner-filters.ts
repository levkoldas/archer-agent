import { Decimal } from "decimal.js";
import { ScanFilterSchema, type ScanFilter, type ScannerFilterSpec } from "./schemas.js";

const integerPattern = /^[+-]?\d+$/;
const decimalPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function scannerFilterIssue(filter: ScanFilter, spec: ScannerFilterSpec | undefined): string | undefined {
  if (!spec || filter.filter_type !== spec.filter_type) return "This criterion is no longer available.";
  if (!spec.supported_predicates.includes(filter.predicate)) return "Choose a supported comparison.";
  const between = filter.predicate === "BETWEEN";
  if (between && filter.values.length !== 2) return "Enter two values for Between, separated by a comma.";
  if (!ScanFilterSchema.safeParse(filter).success) return "Enter nonempty values, each at most 200 characters.";
  if (spec.options.length && filter.values.some((value) => !spec.options.includes(value))) {
    return "Use values from the available options.";
  }
  if ((filter.interval !== undefined && !spec.supported_intervals.includes(filter.interval)) ||
    (filter.length !== undefined && !spec.supported_lengths.includes(filter.length)) ||
    (filter.plot !== undefined && !spec.supported_plots.includes(filter.plot))) {
    return "Choose a supported interval, lookback, and price field.";
  }
  if (spec.value_type === "INTEGER" || spec.value_type === "DECIMAL") {
    const pattern = spec.value_type === "INTEGER" ? integerPattern : decimalPattern;
    let lower: Decimal | undefined;
    for (const value of filter.values) {
      if (!pattern.test(value)) return spec.value_type === "INTEGER" ? "Enter whole numbers." : "Enter decimal numbers.";
      const number = new Decimal(value);
      if (!number.isFinite()) return "Enter finite numbers.";
      if (between && lower?.gt(number)) return "The first value must not exceed the second.";
      lower = number;
    }
  }
  return undefined;
}
