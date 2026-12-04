import type { EquityCoverageTier, EquityFilingRegime, EquitySecurityType } from "@robinhood-agent/shared";

type CoverageInput = {
  identityResolved: boolean;
  securityType: EquitySecurityType;
  filingRegime: EquityFilingRegime;
  hasCik: boolean;
  filingCount: number;
  normalizedMetricCount: number;
  standardizedQuarterCount: number;
  specializedIssuer: boolean;
};

type CoverageDecision = { tier: EquityCoverageTier; reasons: string[] };

/** Persisted, deterministic coverage classification; React never infers it. */
export function computeCoverage(input: CoverageInput): CoverageDecision {
  if (input.securityType === "etf" || input.securityType === "fund" || input.filingRegime === "fund") {
    return { tier: "fund", reasons: ["fund_specific_model_required"] };
  }
  if (!input.identityResolved || input.securityType === "private" || input.filingRegime === "private") {
    return { tier: "market_only", reasons: [input.identityResolved ? "private_or_unregistered" : "identity_unresolved"] };
  }
  if (!input.hasCik) return { tier: "market_only", reasons: ["sec_registrant_unavailable"] };
  if (input.filingCount === 0) return { tier: "unsupported", reasons: ["no_sec_filings"] };
  if (input.normalizedMetricCount === 0) return { tier: "filings_only", reasons: ["standardized_facts_unavailable"] };
  if (input.specializedIssuer || input.standardizedQuarterCount < 4 || input.filingRegime === "foreign_private") {
    return {
      tier: "fundamentals_partial",
      reasons: [
        ...(input.specializedIssuer ? ["specialized_issuer_partial"] : []),
        ...(input.standardizedQuarterCount < 4 ? ["insufficient_quarterly_history"] : []),
        ...(input.filingRegime === "foreign_private" ? ["foreign_private_issuer"] : []),
      ],
    };
  }
  return { tier: "full", reasons: [] };
}
