/**
 * Deterministic date formatting.
 *
 * Client Components participate in server prerendering, so locale/timezone
 * dependent `toLocaleString()` calls can render different text on the server
 * and in the browser and produce hydration mismatches. Every timestamp in the
 * app is therefore formatted with an explicit locale and an explicit timezone
 * (UTC) so the output is identical on both sides. API timestamps are stored
 * and returned in UTC; if a surface ever needs user-local wall-clock time it
 * must opt into that deliberately with a hydration-safe mechanism.
 */

const APP_DATE_LOCALE = "en-US";
const APP_DATE_TIME_ZONE = "UTC";

const dateTimeFormatter = new Intl.DateTimeFormat(APP_DATE_LOCALE, {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZone: APP_DATE_TIME_ZONE,
});

const timeFormatter = new Intl.DateTimeFormat(APP_DATE_LOCALE, {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZone: APP_DATE_TIME_ZONE,
});

const dateFormatter = new Intl.DateTimeFormat(APP_DATE_LOCALE, {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  timeZone: APP_DATE_TIME_ZONE,
});

const shortDateTimeFormatter = new Intl.DateTimeFormat(APP_DATE_LOCALE, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: APP_DATE_TIME_ZONE,
});

function toDate(value: string | number | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

function formatWith(formatter: Intl.DateTimeFormat, value: string | number | Date): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  return formatter.format(date);
}

/** e.g. "8/21/2026, 3:42:11 PM" (UTC). Replaces `toLocaleString()`. */
export function formatDateTime(value: string | number | Date): string {
  return formatWith(dateTimeFormatter, value);
}

/** e.g. "3:42:11 PM" (UTC). Replaces `toLocaleTimeString()`. */
export function formatTime(value: string | number | Date): string {
  return formatWith(timeFormatter, value);
}

/** e.g. "8/21/2026" (UTC). Replaces `toLocaleDateString()`. */
export function formatDate(value: string | number | Date): string {
  return formatWith(dateFormatter, value);
}

/** e.g. "Aug 21, 3:42 PM" (UTC). */
export function formatShortDateTime(value: string | number | Date): string {
  return formatWith(shortDateTimeFormatter, value);
}
