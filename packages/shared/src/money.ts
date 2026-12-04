import { Decimal } from "decimal.js";

Decimal.set({ precision: 50, rounding: Decimal.ROUND_HALF_EVEN, toExpNeg: -40, toExpPos: 40 });

export function decimal(value: string | Decimal): Decimal {
  return value instanceof Decimal ? value : new Decimal(value);
}

export function normalizeDecimal(value: string | Decimal | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  return decimal(value).toFixed();
}

export function formatUsd(value: string | Decimal | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed();
}

/** Never compare money with floating point; use Decimal (spec §11.2). */
export function gte(a: string | Decimal, b: string | Decimal): boolean {
  return decimal(a).gte(decimal(b));
}
export function lte(a: string | Decimal, b: string | Decimal): boolean {
  return decimal(a).lte(decimal(b));
}
export function gt(a: string | Decimal, b: string | Decimal): boolean {
  return decimal(a).gt(decimal(b));
}
export function lt(a: string | Decimal, b: string | Decimal): boolean {
  return decimal(a).lt(decimal(b));
}
export function plus(a: string | Decimal, b: string | Decimal): Decimal {
  return decimal(a).plus(decimal(b));
}
export function minus(a: string | Decimal, b: string | Decimal): Decimal {
  return decimal(a).minus(decimal(b));
}
