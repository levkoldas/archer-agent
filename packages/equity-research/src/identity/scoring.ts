import { z } from "zod";

export const identityEvidenceSchema = z.object({
  subjectIsinAvailable: z.boolean().default(false),
  exactIsin: z.boolean().default(false),
  exactPrimaryTicker: z.boolean().default(false),
  compatibleExchange: z.boolean().default(false),
  strongNameMatch: z.boolean().default(false),
  compatibleSecurityType: z.boolean().default(false),
  compatibleCountryCurrency: z.boolean().default(false),
  securityTypeContradiction: z.boolean().default(false),
  fundCompanyContradiction: z.boolean().default(false),
  differentExactIsin: z.boolean().default(false),
});
export type IdentityEvidence = z.infer<typeof identityEvidenceSchema>;

export const identityScoreSchema = z.object({
  score: z.number().min(0).max(1),
  status: z.enum(["resolved", "review", "rejected", "unresolved"]),
  components: z.record(z.string(), z.number()),
  contradictions: z.array(z.string()),
});
type IdentityScore = z.infer<typeof identityScoreSchema>;

export function scoreIdentityCandidate(input: IdentityEvidence): IdentityScore {
  const contradictions = [
    ...(input.securityTypeContradiction ? ["security_type_contradiction"] : []),
    ...(input.fundCompanyContradiction ? ["fund_company_contradiction"] : []),
    ...(input.differentExactIsin ? ["different_exact_isin"] : []),
  ];
  if (contradictions.length > 0) return { score: 0, status: "rejected", components: {}, contradictions };

  // RHJ's current public `/assets` contract identifies the underlier by the
  // no-prefix `tokenSymbol` but does not expose an ISIN. Preserve the normative
  // ISIN-first weights whenever one is available; otherwise use a conservative
  // official-ticker fallback whose full score requires ticker+exchange, a
  // strong issuer-name match, compatible type, and country/currency. Duplicate
  // high-confidence SEC rows are rejected as ambiguous by the resolver.
  const components = input.subjectIsinAvailable
    ? {
        exact_isin: input.exactIsin ? 0.55 : 0,
        ticker_exchange: input.exactPrimaryTicker && input.compatibleExchange ? 0.15 : 0,
        issuer_name: input.strongNameMatch ? 0.15 : 0,
        security_type: input.compatibleSecurityType ? 0.1 : 0,
        country_currency: input.compatibleCountryCurrency ? 0.05 : 0,
      }
    : {
        exact_isin: 0,
        ticker_exchange: input.exactPrimaryTicker && input.compatibleExchange ? 0.45 : 0,
        issuer_name: input.strongNameMatch ? 0.3 : 0,
        security_type: input.compatibleSecurityType ? 0.15 : 0,
        country_currency: input.compatibleCountryCurrency ? 0.1 : 0,
      };
  const score = Object.values(components).reduce((total, value) => total + value, 0);
  return {
    score,
    status: score >= 0.9 ? "resolved" : score >= 0.7 ? "review" : "unresolved",
    components,
    contradictions,
  };
}
