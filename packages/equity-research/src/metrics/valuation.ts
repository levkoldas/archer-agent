import { Decimal } from "decimal.js";
import type {
  EquityAdrQuoteBasis,
  EquityPriceBundle,
  EquityQualityFlag,
  EquitySharesBasis,
  SourcedMetric,
} from "@robinhood-agent/shared";

type ValuationInputs = {
  prices: EquityPriceBundle;
  shares: { value: string | null; asOf: string | null; sourceId: string | null; basis: EquitySharesBasis };
  adrRatio: string | null;
  adrQuoteBasis: EquityAdrQuoteBasis;
  securityType: string;
  debt: string | null;
  cash: string | null;
  ttmRevenue: string | null;
  ttmCommonNetIncome: string | null;
  ttmOperatingIncome: string | null;
  ttmFreeCashFlow: string | null;
  latestCommonEquity: string | null;
  preferredEquity: string | null;
  noncontrollingInterest: string | null;
  financialCurrencyCompatible: boolean;
  currencyConverted: boolean;
  financialSourceIds: {
    debt: string[];
    cash: string[];
    revenue: string[];
    commonNetIncome: string[];
    operatingIncome: string[];
    freeCashFlow: string[];
    commonEquity: string[];
    preferredEquity: string[];
    noncontrollingInterest: string[];
  };
  allowEnterpriseValue: boolean;
  allowOperatingMultiples: boolean;
  quoteMaxAgeHours: number;
  sharesMaxAgeDays: number;
  now: Date;
};

type ValuationResult = {
  marketCap: string | null;
  enterpriseValue: string | null;
  adjustedShares: string | null;
  metrics: SourcedMetric[];
  qualityFlags: EquityQualityFlag[];
  unavailableReason: string | null;
  enterpriseValueUnavailableReason: string | null;
};

function ageHours(value: string | null, now: Date): number {
  return value ? (now.getTime() - Date.parse(value)) / 3_600_000 : Number.POSITIVE_INFINITY;
}

function multiple(
  key: SourcedMetric["key"],
  label: string,
  numerator: string | null,
  denominator: string | null,
  formula: string,
  sourceIds: string[],
  unavailableReason = "missing_input",
  qualityFlags: EquityQualityFlag[] = [],
): SourcedMetric {
  if (!numerator || !denominator)
    return {
      key,
      label,
      value: null,
      unit: "ratio",
      currency: null,
      periodicity: "ttm",
      periodEnd: null,
      sourceIds,
      qualityFlags,
      formula,
      unavailableReason,
    };
  const divisor = new Decimal(denominator);
  if (!divisor.isPositive())
    return {
      key,
      label,
      value: null,
      unit: "ratio",
      currency: null,
      periodicity: "ttm",
      periodEnd: null,
      sourceIds,
      qualityFlags,
      formula,
      unavailableReason: "non_positive_denominator",
    };
  return {
    key,
    label,
    value: new Decimal(numerator).div(divisor).toFixed(),
    unit: "ratio",
    currency: null,
    periodicity: "ttm",
    periodEnd: null,
    sourceIds,
    qualityFlags,
    formula,
    unavailableReason: null,
  };
}

function uniqueSources(...groups: readonly string[][]): string[] {
  return [...new Set(groups.flat())].slice(0, 30);
}

function classAdjustedShares(input: ValuationInputs): { value: Decimal | null; reason: string | null } {
  if (!input.shares.value) return { value: null, reason: "shares_unavailable" };
  const shares = new Decimal(input.shares.value);
  if (!shares.isPositive()) return { value: null, reason: "shares_unavailable" };
  if (input.securityType === "adr") {
    if (!input.adrRatio || input.adrQuoteBasis === "unknown" || !["adr", "ordinary"].includes(input.shares.basis)) {
      return { value: null, reason: "adr_ratio_uncertain" };
    }
    const ratio = new Decimal(input.adrRatio);
    if (!ratio.isPositive()) return { value: null, reason: "adr_ratio_uncertain" };
    if (input.adrQuoteBasis === input.shares.basis) return { value: shares, reason: null };
    return input.adrQuoteBasis === "adr"
      ? { value: shares.div(ratio), reason: null }
      : { value: shares.mul(ratio), reason: null };
  }
  if (input.securityType !== "common_stock" || !["security_class", "ordinary"].includes(input.shares.basis)) {
    return { value: null, reason: "share_class_uncertain" };
  }
  return { value: shares, reason: null };
}

export function calculateValuation(input: ValuationInputs): ValuationResult {
  const flags: EquityQualityFlag[] = input.currencyConverted ? ["currency_conversion"] : [];
  const price = input.prices.valuationInput.value;
  if (!price || !input.prices.valuationInput.asOf)
    return {
      marketCap: null,
      enterpriseValue: null,
      adjustedShares: null,
      metrics: [],
      qualityFlags: ["stale_quote"],
      unavailableReason: input.prices.valuationInput.reasonUnavailable ?? "quote_unavailable",
      enterpriseValueUnavailableReason: "market_cap_unavailable",
    };
  const quoteAgeHours = ageHours(input.prices.valuationInput.asOf, input.now);
  if (!Number.isFinite(quoteAgeHours) || quoteAgeHours < -1 || quoteAgeHours > input.quoteMaxAgeHours)
    return {
      marketCap: null,
      enterpriseValue: null,
      adjustedShares: null,
      metrics: [],
      qualityFlags: ["stale_quote"],
      unavailableReason: "stale_quote",
      enterpriseValueUnavailableReason: "market_cap_unavailable",
    };
  const valuationPrice = new Decimal(price);
  if (!valuationPrice.isPositive())
    return {
      marketCap: null,
      enterpriseValue: null,
      adjustedShares: null,
      metrics: [],
      qualityFlags: flags,
      unavailableReason: "quote_unavailable",
      enterpriseValueUnavailableReason: "market_cap_unavailable",
    };
  if (!input.shares.value || !input.shares.asOf)
    return {
      marketCap: null,
      enterpriseValue: null,
      adjustedShares: null,
      metrics: [],
      qualityFlags: [...flags, "stale_shares"],
      unavailableReason: "shares_unavailable",
      enterpriseValueUnavailableReason: "market_cap_unavailable",
    };
  const sharesAgeHours = ageHours(`${input.shares.asOf}T00:00:00Z`, input.now);
  if (!Number.isFinite(sharesAgeHours) || sharesAgeHours < -24 || sharesAgeHours > input.sharesMaxAgeDays * 24)
    return {
      marketCap: null,
      enterpriseValue: null,
      adjustedShares: null,
      metrics: [],
      qualityFlags: [...flags, "stale_shares"],
      unavailableReason: "stale_shares",
      enterpriseValueUnavailableReason: "market_cap_unavailable",
    };
  const adjusted = classAdjustedShares(input);
  if (!adjusted.value) {
    const qualityFlag = adjusted.reason === "adr_ratio_uncertain" ? "adr_ratio_uncertain" : "share_class_uncertain";
    return {
      marketCap: null,
      enterpriseValue: null,
      adjustedShares: null,
      metrics: [],
      qualityFlags: [...flags, qualityFlag],
      unavailableReason: adjusted.reason,
      enterpriseValueUnavailableReason: "market_cap_unavailable",
    };
  }
  const marketCap = valuationPrice.mul(adjusted.value).toFixed();
  const enterpriseInputsAvailable =
    input.debt !== null &&
    input.cash !== null &&
    input.preferredEquity !== null &&
    input.noncontrollingInterest !== null;
  const enterpriseValue =
    input.allowEnterpriseValue && input.financialCurrencyCompatible && enterpriseInputsAvailable
      ? new Decimal(marketCap)
          .plus(input.debt as string)
          .plus(input.preferredEquity as string)
          .plus(input.noncontrollingInterest as string)
          .minus(input.cash as string)
          .toFixed()
      : null;
  const financialReason = input.financialCurrencyCompatible ? "missing_input" : "currency_mismatch";
  const enterpriseValueUnavailableReason = enterpriseValue
    ? null
    : !input.allowEnterpriseValue
      ? "specialized_issuer_partial"
      : !input.financialCurrencyCompatible
        ? "currency_mismatch"
        : input.debt === null
          ? "debt_components_unavailable"
          : input.cash === null
            ? "eligible_cash_unavailable"
            : input.preferredEquity === null
              ? "preferred_equity_unavailable"
              : "noncontrolling_interest_unavailable";
  const sourceIds = [input.prices.valuationInput.sourceRef, input.shares.sourceId].filter((value): value is string =>
    Boolean(value),
  );
  const metrics = [
    multiple(
      "pe",
      "P/E",
      marketCap,
      input.ttmCommonNetIncome,
      "market cap / TTM net income available to common",
      uniqueSources(sourceIds, input.financialSourceIds.commonNetIncome),
      financialReason,
      flags,
    ),
    multiple(
      "ps",
      "P/S",
      input.allowOperatingMultiples ? marketCap : null,
      input.ttmRevenue,
      "market cap / TTM revenue",
      uniqueSources(sourceIds, input.financialSourceIds.revenue),
      input.allowOperatingMultiples ? financialReason : "specialized_issuer_partial",
      flags,
    ),
    multiple(
      "pb",
      "P/B",
      marketCap,
      input.latestCommonEquity,
      "market cap / common equity",
      uniqueSources(sourceIds, input.financialSourceIds.commonEquity),
      financialReason,
      flags,
    ),
    multiple(
      "ev_sales",
      "EV / Sales",
      input.allowOperatingMultiples ? enterpriseValue : null,
      input.ttmRevenue,
      "enterprise value / TTM revenue",
      uniqueSources(
        sourceIds,
        input.financialSourceIds.debt,
        input.financialSourceIds.cash,
        input.financialSourceIds.preferredEquity,
        input.financialSourceIds.noncontrollingInterest,
        input.financialSourceIds.revenue,
      ),
      input.allowOperatingMultiples
        ? (enterpriseValueUnavailableReason ?? financialReason)
        : "specialized_issuer_partial",
      flags,
    ),
    multiple(
      "ev_operating_income",
      "EV / Operating income",
      input.allowOperatingMultiples ? enterpriseValue : null,
      input.ttmOperatingIncome,
      "enterprise value / TTM operating income",
      uniqueSources(
        sourceIds,
        input.financialSourceIds.debt,
        input.financialSourceIds.cash,
        input.financialSourceIds.preferredEquity,
        input.financialSourceIds.noncontrollingInterest,
        input.financialSourceIds.operatingIncome,
      ),
      input.allowOperatingMultiples
        ? (enterpriseValueUnavailableReason ?? financialReason)
        : "specialized_issuer_partial",
      flags,
    ),
    multiple(
      "fcf_yield",
      "FCF yield",
      input.allowOperatingMultiples ? input.ttmFreeCashFlow : null,
      marketCap,
      "TTM free cash flow / market cap",
      uniqueSources(sourceIds, input.financialSourceIds.freeCashFlow),
      input.allowOperatingMultiples ? financialReason : "specialized_issuer_partial",
      flags,
    ),
    multiple(
      "earnings_yield",
      "Earnings yield",
      input.ttmCommonNetIncome,
      marketCap,
      "TTM net income available to common / market cap",
      uniqueSources(sourceIds, input.financialSourceIds.commonNetIncome),
      financialReason,
      flags,
    ),
  ];
  return {
    marketCap,
    enterpriseValue,
    adjustedShares: adjusted.value.toFixed(),
    metrics,
    qualityFlags: flags,
    unavailableReason: null,
    enterpriseValueUnavailableReason,
  };
}
