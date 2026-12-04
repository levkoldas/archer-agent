/**
 * Canonical (RFC 8785 / JCS-style) serialization (§14). Used for approval
 * digests and plan hashes so that semantically identical documents always
 * hash identically regardless of key insertion order, case, or bigint
 * representation.
 *
 * Rules implemented here:
 *  - object keys are sorted lexicographically by UTF-16 code units;
 *  - numbers follow RFC 8785: integral values, no leading zeros/exponents,
 *    `-0` collapses to `0`;
 *  - bigint is encoded as `0x<hex>` (deterministic, lossless, distinct from
 *    the plain-number encoding used for small JS numbers);
 *  - `0x…` byte strings (including addresses) are lowercased;
 *  - strings use the RFC 8785 escaping table; the output contains no
 *    whitespace.
 */
import { createHash } from "node:crypto";

const HEX_BYTES = /^0x[0-9a-fA-F]+$/;

function escapeString(value: string): string {
  let result = '"';
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (code === 0x22) result += '\\"';
    else if (code === 0x5c) result += "\\\\";
    else if (code === 0x08) result += "\\b";
    else if (code === 0x0c) result += "\\f";
    else if (code === 0x0a) result += "\\n";
    else if (code === 0x0d) result += "\\r";
    else if (code === 0x09) result += "\\t";
    else if (code < 0x20) result += `\\u${code.toString(16).padStart(4, "0")}`;
    else result += char;
  }
  return `${result}"`;
}

const EXPONENT_FORM_RE = /e/i;

function serializeNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error("Canonical serialization cannot encode non-finite numbers");
  }
  if (Number.isInteger(value) && Math.abs(value) < 1e21) {
    // Integral values within the safe integer range serialize without a
    // decimal point; beyond safe integers we still emit the integral form so
    // two equal floats never diverge (callers should use bigint beyond 2^53).
    return Object.is(value, -0) ? "0" : `${value}`;
  }
  const normalized = `${value}`;
  if (EXPONENT_FORM_RE.test(normalized)) {
    throw new Error("Canonical serialization rejects exponent-form numbers; encode as bigint or decimal string");
  }
  return normalized;
}

/** Deterministic canonical JSON-ish serialization. Throws on unencodable input. */
export function canonicalSerialize(value: unknown): string {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") return serializeNumber(value);
  if (typeof value === "bigint") {
    if (value < 0n) throw new Error("Canonical serialization rejects negative bigint; encode as signed hex string");
    return `"0x${value.toString(16)}"`;
  }
  if (typeof value === "string") {
    if (HEX_BYTES.test(value)) return escapeString(value.toLowerCase());
    return escapeString(value);
  }
  if (typeof value === "undefined") {
    throw new Error("Canonical serialization rejects undefined; omit the field or use null");
  }
  if (typeof value === "function" || typeof value === "symbol") {
    throw new Error("Canonical serialization rejects functions and symbols");
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSerialize(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const item = record[key];
      if (item === undefined) continue; // treat undefined like JSON.stringify omission
      parts.push(`${escapeString(key)}:${canonicalSerialize(item)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new Error(`Canonical serialization cannot encode ${typeof value}`);
}

export function hashHex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Domain-separated SHA-256 hash of a canonical document. */
export function domainHashedHex(domain: string, value: unknown): string {
  return hashHex(`${domain}${canonicalSerialize(value)}`);
}
