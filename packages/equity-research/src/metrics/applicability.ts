import type { EquityFilingRegime, EquityMetricKey, EquitySecurityType } from "@robinhood-agent/shared";

export type IssuerApplicability = "industrial" | "bank" | "insurer" | "reit" | "foreign" | "fund" | "private";

export const overviewKeyMetricKeys = [
  "revenue",
  "gross_profit",
  "operating_income",
  "net_income",
  "net_income_common",
  "common_equity",
  "total_debt",
  "net_debt",
  "free_cash_flow",
] as const satisfies readonly EquityMetricKey[];

const specializedOperatingMetrics = new Set<EquityMetricKey>([
  "revenue",
  "cost_of_revenue",
  "gross_profit",
  "operating_income",
  "operating_cash_flow",
  "capital_expenditure",
  "free_cash_flow",
  "revenue_growth_yoy",
  "revenue_growth_quarter_yoy",
  "revenue_growth_annual_yoy",
  "gross_margin",
  "operating_margin",
  "net_margin",
  "fcf_margin",
  "current_ratio",
  "debt_to_equity",
  "total_debt",
  "net_debt",
  "roic",
  "ps",
  "ev_sales",
  "ev_operating_income",
  "fcf_yield",
]);

export function issuerApplicability(input: {
  sic: string | null;
  filingRegime: EquityFilingRegime;
  securityType: EquitySecurityType;
}): IssuerApplicability {
  if (input.securityType === "fund" || input.securityType === "etf" || input.filingRegime === "fund") return "fund";
  if (input.securityType === "private" || input.filingRegime === "private") return "private";
  if (input.filingRegime === "foreign_private") return "foreign";
  const sic = Number(input.sic);
  if (sic >= 6000 && sic <= 6199) return "bank";
  if (sic >= 6300 && sic <= 6499) return "insurer";
  if (sic === 6798) return "reit";
  return "industrial";
}

export function operatingMetricsApplicable(profile: IssuerApplicability): boolean {
  return profile === "industrial" || profile === "foreign";
}

/**
 * Defines presentation/comparison applicability independently from whether an
 * upstream filing happened to expose a similarly named fact. This prevents a
 * fund, bank, insurer, or private instrument from inheriting industrial ratios
 * merely because a generic tag was present in its filing.
 */
export function equityMetricApplicable(profile: IssuerApplicability, metric: EquityMetricKey): boolean {
  if (profile === "fund" || profile === "private") return false;
  if (profile === "bank" || profile === "insurer" || profile === "reit") {
    return !specializedOperatingMetrics.has(metric);
  }
  return true;
}
