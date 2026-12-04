import { createHash } from "node:crypto";

export function normalizeCik(value: string | number): string {
  const digits = String(value).replace(/\D/g, "");
  if (digits.length === 0 || digits.length > 10) throw new Error("Invalid CIK");
  return digits.padStart(10, "0");
}

export function normalizeAccession(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (!/^\d{18}$/.test(digits)) throw new Error("Invalid SEC accession number");
  return digits;
}

export function displayAccession(value: string): string {
  const digits = normalizeAccession(value);
  return `${digits.slice(0, 10)}-${digits.slice(10, 12)}-${digits.slice(12)}`;
}

export function normalizeIsin(value: string | null | undefined): string | null {
  if (!value) return null;
  const isin = value.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin) && isValidIsinChecksum(isin) ? isin : null;
}

function isValidIsinChecksum(isin: string): boolean {
  const expanded = [...isin]
    .map((character) => (/\d/.test(character) ? character : String(character.charCodeAt(0) - 55)))
    .join("");
  let sum = 0;
  let doubleDigit = false;
  for (let index = expanded.length - 1; index >= 0; index -= 1) {
    let digit = Number(expanded[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

export function normalizeEvmAddress(value: string): string | null {
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : null;
}

const COMPANY_SUFFIXES = /\b(incorporated|inc|corporation|corp|company|co|limited|ltd|plc|sa|nv|ag|holdings?|group)\b/g;

export function normalizeIssuerName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[•·]/g, " ")
    .replace(/\brobinhood\s+token\b/gi, " ")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(COMPANY_SUFFIXES, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function namesStronglyMatch(a: string, b: string): boolean {
  const left = normalizeIssuerName(a);
  const right = normalizeIssuerName(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const leftWords = new Set(left.split(" "));
  const rightWords = new Set(right.split(" "));
  const intersection = [...leftWords].filter((word) => rightWords.has(word)).length;
  return intersection / Math.max(leftWords.size, rightWords.size) >= 0.8;
}

export function securitySlug(label: string, stableId: string): string {
  const stem = normalizeIssuerName(label).replaceAll(" ", "-").slice(0, 120) || "security";
  const suffix = createHash("sha256").update(stableId).digest("hex").slice(0, 10);
  return `${stem}-${suffix}`;
}
