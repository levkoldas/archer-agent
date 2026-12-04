import { createHash } from "node:crypto";
import type { XbrlFactUpsert } from "../../ports/repositories.js";
import type { SecCompanyFacts } from "./types.js";

export function flattenCompanyFacts(
  issuerId: string,
  input: SecCompanyFacts,
  allowlist: ReadonlySet<string>,
  payloadHash?: string,
): XbrlFactUpsert[] {
  const sourcePayloadHash = payloadHash ?? createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const rows: XbrlFactUpsert[] = [];
  for (const [taxonomy, concepts] of Object.entries(input.facts)) {
    for (const [concept, definition] of Object.entries(concepts)) {
      if (!allowlist.has(`${taxonomy}:${concept}`)) continue;
      for (const [unit, facts] of Object.entries(definition.units)) {
        for (const fact of facts) {
          rows.push({
            issuerId,
            taxonomy,
            concept,
            value: String(fact.val),
            unit,
            periodStart: fact.start ?? null,
            periodEnd: fact.end,
            instant: fact.start == null,
            fiscalYear: fact.fy ?? null,
            fiscalPeriod: fact.fp ?? null,
            form: fact.form ?? null,
            frame: fact.frame ?? null,
            accessionNumber: fact.accn?.replace(/\D/g, "") ?? null,
            filedDate: fact.filed ?? null,
            sourcePayloadHash,
            segment: null,
            qualityFlags: [],
          });
        }
      }
    }
  }
  return rows;
}
