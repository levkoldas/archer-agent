import { Decimal } from "decimal.js";

export type EcbRateTable = { baseCurrency: "EUR"; asOf: string; rates: Record<string, string> };

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line.charAt(index);
    if (character === '"') {
      if (quoted && line.charAt(index + 1) === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      cells.push(value);
      value = "";
    } else {
      value += character;
    }
  }
  cells.push(value);
  return cells;
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Parse the ECB EXR daily CSV response without accepting formulas or markup. */
export function parseEcbCsv(input: string): EcbRateTable {
  const lines = input.replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  const headers = lines[0] ? parseCsvRow(lines[0]) : undefined;
  if (!headers) throw new Error("ECB CSV is empty");
  const index = (name: string) => headers.indexOf(name);
  const currencyIndex = index("CURRENCY");
  const periodIndex = index("TIME_PERIOD");
  const valueIndex = index("OBS_VALUE");
  if (currencyIndex < 0 || periodIndex < 0 || valueIndex < 0) throw new Error("ECB CSV fields are missing");
  let asOf = "";
  const rates: Record<string, string> = { EUR: "1" };
  for (const line of lines.slice(1)) {
    const cells = parseCsvRow(line);
    const currency = cells[currencyIndex];
    const period = cells[periodIndex];
    const value = cells[valueIndex];
    if (
      !currency || currency === "EUR" || !/^[A-Z]{3}$/.test(currency) ||
      !period || period < asOf || !validIsoDate(period) || !value || !/^\d+(?:\.\d+)?$/.test(value)
    ) continue;
    const rate = new Decimal(value);
    if (!rate.isFinite() || !rate.gt(0)) continue;
    if (period > asOf) {
      asOf = period;
      for (const key of Object.keys(rates)) if (key !== "EUR") delete rates[key];
    }
    rates[currency] = rate.toFixed();
  }
  if (!asOf || Object.keys(rates).length === 1) throw new Error("ECB CSV contained no rates");
  return { baseCurrency: "EUR", asOf, rates };
}

