import { formatDistanceToNowStrict, parseISO } from "date-fns";

export function utcDayKey(value: Date = new Date()): string {
  return value.toISOString().slice(0, 10);
}

export function relativeTime(value: Date | string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const time = value instanceof Date ? value : parseISO(value);
  return formatDistanceToNowStrict(time, { addSuffix: true });
}
