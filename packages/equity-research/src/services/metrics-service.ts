import { Decimal } from "decimal.js";
import type {
  EquityFinancialObservation,
  EquityMetricKey,
  EquityQualityFlag,
  SourcedMetric,
  SourcedMetricCalculationInput,
} from "@robinhood-agent/shared";
import type {
  EquityIngestionRepository,
  EquityMarketDataReader,
  EquityResearchReadRepository,
  MetricSnapshotUpsert,
} from "../ports/repositories.js";
import type { Clock } from "../ports/clock.js";
import { growthMetric, ratioMetric, sumMetric, type MetricInput } from "../metrics/calculate.js";
import { calculateValuation } from "../metrics/valuation.js";
import { issuerApplicability, operatingMetricsApplicable } from "../metrics/applicability.js";
import { normalizeQualityFlags } from "../xbrl/quality.js";

export const METRIC_CALCULATOR_VERSION = "metrics:2026-08-29.1";

function input(row: EquityFinancialObservation | null): MetricInput | undefined {
  if (!row) return undefined;
  return {
    value: row.value,
    sourceIds: row.sourceIds,
    periodEnd: row.periodEnd,
    unit: row.unit,
    currency: row.currency,
    qualityFlags: row.qualityFlags,
  };
}

type ObservationIndex = {
  byKey: Map<EquityMetricKey, EquityFinancialObservation[]>;
  byKeyPeriod: Map<string, EquityFinancialObservation[]>;
  epochMs: Map<string, number>;
};

/** One pass over the issuer's observations builds per-key and per-periodicity
 * buckets plus parsed period-end timestamps. Every metric helper below reuses
 * these instead of re-filtering, re-sorting, and re-parsing dates per metric. */
function buildObservationIndex(rows: readonly EquityFinancialObservation[]): ObservationIndex {
  const byKey = new Map<EquityMetricKey, EquityFinancialObservation[]>();
  const byKeyPeriod = new Map<string, EquityFinancialObservation[]>();
  const epochMs = new Map<string, number>();
  for (const row of rows) {
    const keyRows = byKey.get(row.metricKey) ?? [];
    keyRows.push(row);
    byKey.set(row.metricKey, keyRows);
    const periodKey = `${row.metricKey}:${row.periodicity}`;
    const periodRows = byKeyPeriod.get(periodKey) ?? [];
    periodRows.push(row);
    byKeyPeriod.set(periodKey, periodRows);
    if (!epochMs.has(row.periodEnd)) epochMs.set(row.periodEnd, Date.parse(`${row.periodEnd}T00:00:00Z`));
  }
  return { byKey, byKeyPeriod, epochMs };
}

function latest(
  index: ObservationIndex,
  metric: EquityMetricKey,
  periodicity?: string,
): EquityFinancialObservation | null {
  const rows = periodicity
    ? (index.byKeyPeriod.get(`${metric}:${periodicity}`) ?? [])
    : (index.byKey.get(metric) ?? []);
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0] ?? null;
}

const ttmLabels: Partial<Record<EquityMetricKey, string>> = {
  revenue: "Revenue",
  gross_profit: "Gross profit",
  operating_income: "Operating income",
  net_income: "Net income",
  net_income_common: "Net income available to common",
  free_cash_flow: "Free cash flow",
};

function ttm(index: ObservationIndex, metric: EquityMetricKey): SourcedMetric {
  const quarters = [...(index.byKeyPeriod.get(`${metric}:quarter`) ?? [])]
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))
    .slice(0, 4);
  const label = ttmLabels[metric] ?? metric.replaceAll("_", " ");
  if (quarters.length < 4) {
    const noStandardizedFacts = quarters.length === 0;
    return {
      key: metric,
      label,
      value: null,
      unit: new Set(quarters.map((row) => row.unit)).size === 1 ? (quarters[0]?.unit ?? null) : null,
      currency: new Set(quarters.map((row) => row.currency)).size === 1 ? (quarters[0]?.currency ?? null) : null,
      periodicity: "ttm",
      periodEnd: quarters[0]?.periodEnd ?? null,
      sourceIds: [...new Set(quarters.flatMap((row) => row.sourceIds))],
      qualityFlags: [
        ...new Set([
          ...quarters.flatMap((row) => row.qualityFlags),
          ...(noStandardizedFacts ? [] : (["insufficient_history"] as const)),
        ]),
      ],
      formula: "sum of latest four standalone quarters",
      unavailableReason: noStandardizedFacts ? "standardized_fact_unavailable" : "insufficient_history",
    };
  }
  const units = new Set(quarters.map((row) => row.unit));
  const currencies = new Set(quarters.map((row) => row.currency));
  const periodEnds = new Set(quarters.map((row) => row.periodEnd));
  const contiguous = quarters.slice(0, -1).every((row, i) => {
    const next = quarters[i + 1];
    if (!next) return false;
    const gapDays =
      ((index.epochMs.get(row.periodEnd) ?? Number.NaN) - (index.epochMs.get(next.periodEnd) ?? Number.NaN)) /
      86_400_000;
    return gapDays >= 70 && gapDays <= 120;
  });
  if (
    units.size !== 1 ||
    currencies.size !== 1 ||
    periodEnds.size !== 4 ||
    !contiguous ||
    quarters.some((row) => row.qualityFlags.includes("source_conflict"))
  ) {
    return {
      key: metric,
      label,
      value: null,
      unit: null,
      currency: null,
      periodicity: "ttm",
      periodEnd: quarters[0]?.periodEnd ?? null,
      sourceIds: [...new Set(quarters.flatMap((row) => row.sourceIds))],
      qualityFlags: [...new Set([...quarters.flatMap((row) => row.qualityFlags), "source_conflict" as const])],
      formula: "sum of latest four compatible standalone quarters",
      unavailableReason: "incompatible_quarters",
    };
  }
  return sumMetric(
    metric,
    label,
    quarters.map((row) => input(row) as MetricInput),
    "sum of latest four compatible standalone quarters",
  );
}

function previousInstant(
  index: ObservationIndex,
  metric: EquityMetricKey,
  current: EquityFinancialObservation | null,
): EquityFinancialObservation | null {
  if (!current) return null;
  const currentEpoch = index.epochMs.get(current.periodEnd) ?? Number.NaN;
  return (
    (index.byKeyPeriod.get(`${metric}:instant`) ?? [])
      .filter((row) => row.periodEnd < current.periodEnd)
      .map((row) => ({
        row,
        distance: Math.abs((currentEpoch - (index.epochMs.get(row.periodEnd) ?? Number.NaN)) / 86_400_000 - 365),
      }))
      .filter(({ distance }) => distance <= 70)
      .sort((left, right) => left.distance - right.distance)[0]?.row ?? null
  );
}

function averageInput(
  left: EquityFinancialObservation | null,
  right: EquityFinancialObservation | null,
): MetricInput | undefined {
  if (!left || !right || left.unit !== right.unit || left.currency !== right.currency) return undefined;
  return {
    value: new Decimal(left.value).plus(right.value).div(2).toFixed(),
    sourceIds: [...new Set([...left.sourceIds, ...right.sourceIds])],
    periodEnd: left.periodEnd > right.periodEnd ? left.periodEnd : right.periodEnd,
    unit: left.unit,
    currency: left.currency,
    qualityFlags: [...new Set([...left.qualityFlags, ...right.qualityFlags])],
  };
}

function unavailableMetric(
  key: EquityMetricKey,
  label: string,
  formula: string,
  reason: string,
  qualityFlags: EquityQualityFlag[] = [],
  shape: Pick<SourcedMetric, "unit" | "periodicity"> = { unit: "ratio", periodicity: "ttm" },
): SourcedMetric {
  return {
    key,
    label,
    value: null,
    unit: shape.unit,
    currency: null,
    periodicity: shape.periodicity,
    periodEnd: null,
    sourceIds: [],
    qualityFlags,
    formula,
    unavailableReason: reason,
  };
}

function sourcedInput(metric: SourcedMetric): MetricInput | undefined {
  if (metric.value === null) return undefined;
  return {
    value: metric.value,
    sourceIds: metric.sourceIds,
    periodEnd: metric.periodEnd,
    unit: metric.unit,
    currency: metric.currency,
    qualityFlags: metric.qualityFlags,
  };
}

function derivedInstantMetric(
  key: EquityMetricKey,
  label: string,
  values: readonly (MetricInput | undefined)[],
  formula: string,
  calculate: (inputs: readonly Decimal[]) => Decimal,
  validate?: (inputs: readonly MetricInput[]) => string | null,
): SourcedMetric {
  const present = values.filter((value): value is MetricInput => Boolean(value));
  const sourceIds = [...new Set(present.flatMap((value) => value.sourceIds))];
  const qualityFlags = normalizeQualityFlags(present.flatMap((value) => value.qualityFlags));
  const periodEnd =
    present
      .map((value) => value.periodEnd ?? "")
      .sort()
      .at(-1) || null;
  const unavailable = (reason: string, flags = qualityFlags): SourcedMetric => ({
    key,
    label,
    value: null,
    unit: present[0]?.unit ?? null,
    currency: present[0]?.currency ?? null,
    periodicity: "instant",
    periodEnd,
    sourceIds,
    qualityFlags: flags,
    formula,
    unavailableReason: reason,
  });
  if (present.length !== values.length || present.some((value) => value.value === null))
    return unavailable("missing_input");
  if (new Set(present.map((value) => value.periodEnd)).size !== 1)
    return unavailable("incompatible_periods", normalizeQualityFlags([...qualityFlags, "source_conflict"]));
  if (new Set(present.map((value) => value.unit)).size !== 1)
    return unavailable("unit_mismatch", normalizeQualityFlags([...qualityFlags, "unit_mismatch"]));
  if (new Set(present.map((value) => value.currency)).size !== 1) return unavailable("currency_mismatch");
  if (present.some((value) => value.qualityFlags.includes("source_conflict"))) return unavailable("source_conflict");
  const policyReason = validate?.(present) ?? null;
  if (policyReason) return unavailable(policyReason);
  return {
    key,
    label,
    value: calculate(present.map((value) => new Decimal(value.value as string))).toFixed(),
    unit: present[0]?.unit ?? null,
    currency: present[0]?.currency ?? null,
    periodicity: "instant",
    periodEnd,
    sourceIds,
    qualityFlags,
    formula,
    unavailableReason: null,
  };
}

function comparableRevenueGrowth(index: ObservationIndex, periodicity: "quarter" | "annual"): SourcedMetric {
  const key =
    periodicity === "quarter" ? ("revenue_growth_quarter_yoy" as const) : ("revenue_growth_annual_yoy" as const);
  const label = periodicity === "quarter" ? "Quarterly revenue growth YoY" : "Annual revenue growth YoY";
  const formula =
    periodicity === "quarter"
      ? "current standalone-quarter revenue / prior-year standalone-quarter revenue - 1"
      : "current annual revenue / prior annual revenue - 1";
  const series = [...(index.byKeyPeriod.get(`revenue:${periodicity}`) ?? [])].sort((left, right) =>
    right.periodEnd.localeCompare(left.periodEnd),
  );
  const current = series[0] ?? null;
  const prior = current
    ? (series.find((row) => {
        const days =
          ((index.epochMs.get(current.periodEnd) ?? Number.NaN) - (index.epochMs.get(row.periodEnd) ?? Number.NaN)) /
          86_400_000;
        return (
          days >= (periodicity === "quarter" ? 330 : 300) &&
          days <= (periodicity === "quarter" ? 400 : 430) &&
          row.unit === current.unit &&
          row.currency === current.currency
        );
      }) ?? null)
    : null;
  if (!current || !prior) {
    return unavailableMetric(key, label, formula, "insufficient_history", ["insufficient_history"]);
  }
  const result = growthMetric(key, label, input(current), input(prior), formula);
  if (current.qualityFlags.includes("source_conflict") || prior.qualityFlags.includes("source_conflict")) {
    return {
      ...result,
      value: null,
      unavailableReason: "source_conflict",
      qualityFlags: normalizeQualityFlags([...result.qualityFlags, "source_conflict"]),
    };
  }
  return result;
}

function ttmRevenueGrowth(index: ObservationIndex): SourcedMetric {
  const formula = "latest four-quarter revenue / preceding four-quarter revenue - 1";
  const quarters = [...(index.byKeyPeriod.get("revenue:quarter") ?? [])]
    .sort((left, right) => right.periodEnd.localeCompare(left.periodEnd))
    .slice(0, 8);
  if (quarters.length < 8) {
    return {
      ...unavailableMetric("revenue_growth_yoy", "TTM revenue growth YoY", formula, "insufficient_history", [
        ...new Set([...quarters.flatMap((row) => row.qualityFlags), "insufficient_history" as const]),
      ]),
      periodEnd: quarters[0]?.periodEnd ?? null,
      sourceIds: [...new Set(quarters.flatMap((row) => row.sourceIds))],
    };
  }
  const compatible =
    new Set(quarters.map((row) => row.periodEnd)).size === 8 &&
    new Set(quarters.map((row) => row.unit)).size === 1 &&
    new Set(quarters.map((row) => row.currency)).size === 1 &&
    !quarters.some((row) => row.qualityFlags.includes("source_conflict")) &&
    quarters.slice(0, -1).every((row, i) => {
      const next = quarters[i + 1];
      if (!next) return false;
      const gapDays =
        ((index.epochMs.get(row.periodEnd) ?? Number.NaN) - (index.epochMs.get(next.periodEnd) ?? Number.NaN)) /
        86_400_000;
      return gapDays >= 70 && gapDays <= 120;
    });
  if (!compatible) {
    return unavailableMetric("revenue_growth_yoy", "TTM revenue growth YoY", formula, "incompatible_quarters", [
      "source_conflict",
    ]);
  }
  const current = sumMetric(
    "revenue",
    "Current TTM revenue",
    quarters.slice(0, 4).map((row) => input(row) as MetricInput),
    "sum of latest four compatible standalone quarters",
  );
  const prior = sumMetric(
    "revenue",
    "Prior TTM revenue",
    quarters.slice(4, 8).map((row) => input(row) as MetricInput),
    "sum of preceding four compatible standalone quarters",
  );
  return growthMetric(
    "revenue_growth_yoy",
    "TTM revenue growth YoY",
    sourcedInput(current),
    sourcedInput(prior),
    formula,
  );
}

export class EquityMetricsService {
  constructor(
    private readonly repository: EquityIngestionRepository & EquityResearchReadRepository,
    private readonly marketData: EquityMarketDataReader,
    private readonly clock: Clock,
  ) {}

  async rebuildSecurity(securityId: string): Promise<MetricSnapshotUpsert | null> {
    const security = await this.repository.getSecurity(securityId);
    if (!security) return null;
    const issuerId = security.issuer?.id ?? null;
    const observations = issuerId ? await this.repository.listIssuerObservations(issuerId) : [];
    const market = await this.marketData.getPriceBundle(security);
    const profile = issuerApplicability({
      sic: security.issuer?.sic ?? null,
      filingRegime: security.issuer?.filingRegime ?? "unknown",
      securityType: security.securityType,
    });
    const operatingCompany = operatingMetricsApplicable(profile);

    const index = buildObservationIndex(observations);
    const ttmRevenue = ttm(index, "revenue");
    const ttmGrossProfit = ttm(index, "gross_profit");
    const ttmOperatingIncome = ttm(index, "operating_income");
    const ttmNetIncome = ttm(index, "net_income");
    const ttmCommonNetIncome = ttm(index, "net_income_common");
    const freeCashFlow = { ...ttm(index, "free_cash_flow"), label: "Free cash flow" };

    const currentAssets = latest(index, "current_assets", "instant");
    const currentLiabilities = latest(index, "current_liabilities", "instant");
    const assets = latest(index, "assets", "instant");
    const equity = latest(index, "equity", "instant");
    const preferredEquity = latest(index, "preferred_equity", "instant");
    const noncontrollingInterest = latest(index, "noncontrolling_interest", "instant");
    const cash = latest(index, "cash", "instant");
    const shortDebt = latest(index, "short_term_debt", "instant");
    const longDebt = latest(index, "long_term_debt", "instant");
    const shares = latest(index, "shares_outstanding", "instant");
    const totalDebtMetric = derivedInstantMetric(
      "total_debt",
      "Total debt",
      [input(shortDebt), input(longDebt)],
      "current debt and lease obligations + noncurrent long-term debt",
      ([currentDebt, noncurrentDebt]) => (currentDebt ?? new Decimal(0)).plus(noncurrentDebt ?? 0),
      ([currentDebt]) =>
        currentDebt?.qualityFlags.includes("concept_fallback") ? "current_debt_components_incomplete" : null,
    );
    const eligibleCash = cash && !cash.qualityFlags.includes("concept_fallback") ? cash : null;
    const netDebtMetric = derivedInstantMetric(
      "net_debt",
      "Net debt",
      [sourcedInput(totalDebtMetric), input(cash)],
      "total debt - eligible unrestricted cash and cash equivalents",
      ([totalDebt, cashValue]) => (totalDebt ?? new Decimal(0)).minus(cashValue ?? 0),
      ([, cashValue]) => (cashValue?.qualityFlags.includes("concept_fallback") ? "eligible_cash_unavailable" : null),
    );
    const commonEquityMetric = derivedInstantMetric(
      "common_equity",
      "Common equity",
      [input(equity), input(preferredEquity)],
      "stockholders' equity attributable to parent - reported preferred equity",
      ([parentEquity, preferred]) => (parentEquity ?? new Decimal(0)).minus(preferred ?? 0),
    );
    const totalDebt = totalDebtMetric.value;
    const debtSourceIds = totalDebtMetric.sourceIds;
    const growth = ttmRevenueGrowth(index);
    const quarterlyGrowth = comparableRevenueGrowth(index, "quarter");
    const annualGrowth = comparableRevenueGrowth(index, "annual");
    const roa = ratioMetric(
      "roa",
      "Return on assets",
      sourcedInput(ttmNetIncome),
      averageInput(assets, previousInstant(index, "assets", assets)),
      "TTM net income / average assets",
      { denominatorMustBePositive: true },
    );
    const roe = ratioMetric(
      "roe",
      "Return on equity",
      sourcedInput(ttmNetIncome),
      averageInput(equity, previousInstant(index, "equity", equity)),
      "TTM net income / average equity",
      { denominatorMustBePositive: true },
    );
    const specializedFlag: EquityQualityFlag[] = operatingCompany ? [] : ["specialized_issuer_partial"];
    const operatingMetrics: SourcedMetric[] = operatingCompany
      ? [
          ttmRevenue,
          ttmGrossProfit,
          ttmOperatingIncome,
          freeCashFlow,
          totalDebtMetric,
          netDebtMetric,
          growth,
          quarterlyGrowth,
          annualGrowth,
          ratioMetric(
            "gross_margin",
            "Gross margin",
            sourcedInput(ttmGrossProfit),
            sourcedInput(ttmRevenue),
            "TTM gross profit / TTM revenue",
            { denominatorMustBePositive: true },
          ),
          ratioMetric(
            "operating_margin",
            "Operating margin",
            sourcedInput(ttmOperatingIncome),
            sourcedInput(ttmRevenue),
            "TTM operating income / TTM revenue",
            { denominatorMustBePositive: true },
          ),
          ratioMetric(
            "net_margin",
            "Net margin",
            sourcedInput(ttmNetIncome),
            sourcedInput(ttmRevenue),
            "TTM net income / TTM revenue",
            { denominatorMustBePositive: true },
          ),
          ratioMetric(
            "fcf_margin",
            "FCF margin",
            sourcedInput(freeCashFlow),
            sourcedInput(ttmRevenue),
            "TTM free cash flow / TTM revenue",
            { denominatorMustBePositive: true },
          ),
          ratioMetric(
            "current_ratio",
            "Current ratio",
            input(currentAssets),
            input(currentLiabilities),
            "current assets / current liabilities",
            { denominatorMustBePositive: true },
          ),
          ratioMetric(
            "debt_to_equity",
            "Debt to equity",
            sourcedInput(totalDebtMetric),
            input(equity),
            "total debt / equity",
            { denominatorMustBePositive: true },
          ),
        ]
      : [
          unavailableMetric(
            "total_debt",
            "Total debt",
            "current debt and lease obligations + noncurrent long-term debt",
            "specialized_issuer_partial",
            specializedFlag,
            { unit: null, periodicity: "instant" },
          ),
          unavailableMetric(
            "net_debt",
            "Net debt",
            "total debt - eligible unrestricted cash and cash equivalents",
            "specialized_issuer_partial",
            specializedFlag,
            { unit: null, periodicity: "instant" },
          ),
          unavailableMetric(
            "revenue_growth_yoy",
            "TTM revenue growth YoY",
            "latest four-quarter revenue / preceding four-quarter revenue - 1",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "revenue_growth_quarter_yoy",
            "Quarterly revenue growth YoY",
            "current standalone-quarter revenue / prior-year standalone-quarter revenue - 1",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "revenue_growth_annual_yoy",
            "Annual revenue growth YoY",
            "current annual revenue / prior annual revenue - 1",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "gross_margin",
            "Gross margin",
            "TTM gross profit / TTM revenue",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "operating_margin",
            "Operating margin",
            "TTM operating income / TTM revenue",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "net_margin",
            "Net margin",
            "TTM net income / TTM revenue",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "fcf_margin",
            "FCF margin",
            "TTM free cash flow / TTM revenue",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "current_ratio",
            "Current ratio",
            "current assets / current liabilities",
            "specialized_issuer_partial",
            specializedFlag,
          ),
          unavailableMetric(
            "debt_to_equity",
            "Debt to equity",
            "total debt / equity",
            "specialized_issuer_partial",
            specializedFlag,
          ),
        ];
    const baseMetrics: SourcedMetric[] = [
      ttmNetIncome,
      ttmCommonNetIncome,
      commonEquityMetric,
      roa,
      roe,
      unavailableMetric(
        "roic",
        "Return on invested capital",
        "NOPAT / average invested capital",
        "missing_tax_and_invested_capital_inputs",
      ),
      ...operatingMetrics,
    ];

    const valuationCurrency = market.prices.valuationInput.currency;
    const monetaryInputs = [
      { value: ttmRevenue.value, currency: ttmRevenue.currency },
      { value: ttmNetIncome.value, currency: ttmNetIncome.currency },
      { value: ttmCommonNetIncome.value, currency: ttmCommonNetIncome.currency },
      { value: ttmOperatingIncome.value, currency: ttmOperatingIncome.currency },
      { value: freeCashFlow.value, currency: freeCashFlow.currency },
      { value: totalDebt, currency: totalDebtMetric.currency },
      { value: eligibleCash?.value ?? null, currency: eligibleCash?.currency ?? null },
      { value: equity?.value ?? null, currency: equity?.currency ?? null },
      { value: commonEquityMetric.value, currency: commonEquityMetric.currency },
      { value: preferredEquity?.value ?? null, currency: preferredEquity?.currency ?? null },
      { value: noncontrollingInterest?.value ?? null, currency: noncontrollingInterest?.currency ?? null },
    ].filter((entry) => entry.value !== null);
    const financialCurrencies = new Set(
      monetaryInputs.map((entry) => entry.currency).filter((currency): currency is string => Boolean(currency)),
    );
    const hasUnlabelledCurrency = monetaryInputs.some((entry) => !entry.currency);
    const financialCurrency = financialCurrencies.size === 1 ? ([...financialCurrencies][0] ?? null) : null;
    const needsFx = Boolean(financialCurrency && valuationCurrency && financialCurrency !== valuationCurrency);
    const fx =
      needsFx && financialCurrency && valuationCurrency
        ? await this.repository.getFxConversion(financialCurrency, valuationCurrency, 7)
        : null;
    const financialCurrencyCompatible =
      monetaryInputs.length === 0 ||
      Boolean(
        valuationCurrency &&
        !hasUnlabelledCurrency &&
        financialCurrencies.size === 1 &&
        (financialCurrency === valuationCurrency || fx),
      );
    const convertMonetary = (value: string | null, currency: string | null): string | null => {
      if (value === null) return null;
      if (!currency || !valuationCurrency) return null;
      if (currency === valuationCurrency) return value;
      if (fx && currency === financialCurrency) return new Decimal(value).mul(fx.factor).toFixed();
      return null;
    };
    const financialSources = (values: readonly string[]): string[] =>
      [...new Set([...values, ...(fx ? [fx.source.id] : [])])].slice(0, 30);

    const now = this.clock.now();
    const asOf = now.toISOString();
    const snapshotDate = asOf.slice(0, 10);
    const valuation = calculateValuation({
      prices: market.prices,
      shares: {
        value: shares?.value ?? null,
        asOf: shares?.periodEnd ?? null,
        sourceId: shares?.sourceIds[0] ?? null,
        basis: security.sharesBasis,
      },
      adrRatio: security.adrRatio,
      adrQuoteBasis: security.adrQuoteBasis,
      securityType: security.securityType,
      debt: convertMonetary(totalDebt, totalDebtMetric.currency),
      cash: convertMonetary(eligibleCash?.value ?? null, eligibleCash?.currency ?? null),
      ttmRevenue: convertMonetary(ttmRevenue.value, ttmRevenue.currency),
      ttmCommonNetIncome: convertMonetary(ttmCommonNetIncome.value, ttmCommonNetIncome.currency),
      ttmOperatingIncome: convertMonetary(ttmOperatingIncome.value, ttmOperatingIncome.currency),
      ttmFreeCashFlow: convertMonetary(freeCashFlow.value, freeCashFlow.currency),
      latestCommonEquity: convertMonetary(commonEquityMetric.value, commonEquityMetric.currency),
      preferredEquity: convertMonetary(preferredEquity?.value ?? null, preferredEquity?.currency ?? null),
      noncontrollingInterest: convertMonetary(
        noncontrollingInterest?.value ?? null,
        noncontrollingInterest?.currency ?? null,
      ),
      financialCurrencyCompatible,
      currencyConverted: Boolean(fx),
      financialSourceIds: {
        debt: financialSources(debtSourceIds),
        cash: financialSources(eligibleCash?.sourceIds ?? []),
        revenue: financialSources(ttmRevenue.sourceIds),
        commonNetIncome: financialSources(ttmCommonNetIncome.sourceIds),
        operatingIncome: financialSources(ttmOperatingIncome.sourceIds),
        freeCashFlow: financialSources(freeCashFlow.sourceIds),
        commonEquity: financialSources(commonEquityMetric.sourceIds),
        preferredEquity: financialSources(preferredEquity?.sourceIds ?? []),
        noncontrollingInterest: financialSources(noncontrollingInterest?.sourceIds ?? []),
      },
      allowEnterpriseValue: operatingCompany || profile === "reit",
      allowOperatingMultiples: operatingCompany,
      quoteMaxAgeHours: 24,
      sharesMaxAgeDays: 550,
      now,
    });
    const requiredValuationMetrics: Array<[EquityMetricKey, string, string]> = [
      ["pe", "P/E", "market cap / TTM net income available to common"],
      ["ps", "P/S", "market cap / TTM revenue"],
      ["pb", "P/B", "market cap / common equity"],
      ["ev_sales", "EV / Sales", "enterprise value / TTM revenue"],
      ["ev_operating_income", "EV / Operating income", "enterprise value / TTM operating income"],
      ["fcf_yield", "FCF yield", "TTM free cash flow / market cap"],
      ["earnings_yield", "Earnings yield", "TTM net income available to common / market cap"],
    ];
    const valuationMetrics = [...valuation.metrics];
    for (const [key, label, formula] of requiredValuationMetrics) {
      if (!valuationMetrics.some((metric) => metric.key === key)) {
        valuationMetrics.push(
          unavailableMetric(
            key,
            label,
            formula,
            valuation.unavailableReason ?? "required_input_unavailable",
            valuation.qualityFlags,
          ),
        );
      }
    }
    const valuationSourceIds = [market.prices.valuationInput.sourceRef, shares?.sourceIds[0] ?? null].filter(
      (value): value is string => Boolean(value),
    );
    const conversionFor = (currency: string | null): SourcedMetricCalculationInput["conversion"] => {
      if (
        !fx ||
        !currency ||
        !financialCurrency ||
        !valuationCurrency ||
        currency !== financialCurrency ||
        currency === valuationCurrency
      ) {
        return null;
      }
      return {
        rate: fx.factor,
        fromCurrency: currency,
        toCurrency: valuationCurrency,
        asOf: fx.asOf,
        sourceId: fx.source.id,
      };
    };
    const financialCalculationInput = (entry: {
      key: string;
      label: string;
      value: string | null;
      currency: string | null;
      unit: string | null;
      asOf: string | null;
      sourceIds: readonly string[];
      transformation: string | null;
    }): SourcedMetricCalculationInput => {
      const conversion = conversionFor(entry.currency);
      const calculationValue = convertMonetary(entry.value, entry.currency);
      const conversionDescription = conversion
        ? `converted ${conversion.fromCurrency} to ${conversion.toCurrency} at ECB factor ${conversion.rate} dated ${conversion.asOf}`
        : null;
      return {
        key: entry.key,
        label: entry.label,
        originalValue: entry.value,
        originalCurrency: entry.currency,
        calculationValue,
        calculationCurrency: calculationValue === null ? null : (conversion?.toCurrency ?? entry.currency),
        unit: entry.unit,
        asOf: entry.asOf,
        sourceIds: [...new Set([...entry.sourceIds, ...(conversion ? [conversion.sourceId] : [])])].slice(0, 30),
        transformation:
          [entry.transformation, conversionDescription].filter((value): value is string => Boolean(value)).join("; ") ||
          null,
        conversion,
      };
    };
    const directCalculationInput = (
      entry: Omit<SourcedMetricCalculationInput, "conversion">,
    ): SourcedMetricCalculationInput => ({
      ...entry,
      sourceIds: [...new Set(entry.sourceIds)].slice(0, 30),
      conversion: null,
    });
    const quoteCalculationInput = directCalculationInput({
      key: "valuation_price",
      label: "RHJ underlying/reference valuation price",
      originalValue: market.prices.valuationInput.value,
      originalCurrency: valuationCurrency,
      calculationValue: market.prices.valuationInput.value,
      calculationCurrency: valuationCurrency,
      unit: "price_per_share",
      asOf: market.prices.valuationInput.asOf,
      sourceIds: market.prices.valuationInput.sourceRef ? [market.prices.valuationInput.sourceRef] : [],
      transformation: "No token-market price, token supply, or DEX FDV substitution",
    });
    const sharesTransformation =
      security.securityType === "adr"
        ? security.adrRatio && security.adrQuoteBasis !== security.sharesBasis
          ? `converted ${security.sharesBasis} share basis to ${security.adrQuoteBasis} quote basis using ADR ratio ${security.adrRatio}`
          : `validated ${security.sharesBasis} share basis against ${security.adrQuoteBasis} quote basis`
        : `validated ${security.sharesBasis} shares as the matched security-class basis`;
    const sharesCalculationInput = directCalculationInput({
      key: "basis_adjusted_shares",
      label: "Basis-adjusted shares",
      originalValue: shares?.value ?? null,
      originalCurrency: null,
      calculationValue: valuation.adjustedShares,
      calculationCurrency: null,
      unit: "shares",
      asOf: shares?.periodEnd ?? null,
      sourceIds: shares?.sourceIds ?? [],
      transformation: sharesTransformation,
    });
    const statementInput = (metric: SourcedMetric, key = metric.key, label = metric.label) =>
      financialCalculationInput({
        key,
        label,
        value: metric.value,
        currency: metric.currency,
        unit: metric.unit,
        asOf: metric.periodEnd,
        sourceIds: metric.sourceIds,
        transformation: metric.formula,
      });
    const observationInput = (
      key: string,
      label: string,
      observation: EquityFinancialObservation | null,
      transformation: string | null = null,
    ) =>
      financialCalculationInput({
        key,
        label,
        value: observation?.value ?? null,
        currency: observation?.currency ?? null,
        unit: observation?.unit ?? null,
        asOf: observation?.periodEnd ?? null,
        sourceIds: observation?.sourceIds ?? [],
        transformation,
      });
    const marketCapCalculationInput = directCalculationInput({
      key: "market_cap",
      label: "Market capitalization",
      originalValue: valuation.marketCap,
      originalCurrency: valuationCurrency,
      calculationValue: valuation.marketCap,
      calculationCurrency: valuationCurrency,
      unit: valuationCurrency,
      asOf,
      sourceIds: valuationSourceIds,
      transformation: "valuation price × basis-adjusted shares",
    });
    const enterpriseValueCalculationInput = directCalculationInput({
      key: "enterprise_value",
      label: "Enterprise value",
      originalValue: valuation.enterpriseValue,
      originalCurrency: valuationCurrency,
      calculationValue: valuation.enterpriseValue,
      calculationCurrency: valuationCurrency,
      unit: valuationCurrency,
      asOf,
      sourceIds: [
        ...new Set([
          ...valuationSourceIds,
          ...financialSources(debtSourceIds),
          ...financialSources(eligibleCash?.sourceIds ?? []),
          ...financialSources(preferredEquity?.sourceIds ?? []),
          ...financialSources(noncontrollingInterest?.sourceIds ?? []),
        ]),
      ].slice(0, 30),
      transformation: "market cap + debt + preferred equity + noncontrolling interest - eligible cash",
    });
    const debtCalculationInput = statementInput(totalDebtMetric);
    const cashCalculationInput = observationInput(
      "cash",
      "Eligible cash and cash equivalents",
      eligibleCash,
      "restricted or concept-fallback cash is excluded",
    );
    const preferredCalculationInput = observationInput("preferred_equity", "Preferred equity", preferredEquity);
    const noncontrollingCalculationInput = observationInput(
      "noncontrolling_interest",
      "Noncontrolling interest",
      noncontrollingInterest,
    );
    const revenueCalculationInput = statementInput(ttmRevenue, "revenue", "TTM revenue");
    const commonIncomeCalculationInput = statementInput(
      ttmCommonNetIncome,
      "net_income_common",
      "TTM net income available to common",
    );
    const operatingIncomeCalculationInput = statementInput(
      ttmOperatingIncome,
      "operating_income",
      "TTM operating income",
    );
    const freeCashFlowCalculationInput = statementInput(freeCashFlow, "free_cash_flow", "TTM free cash flow");
    const commonEquityCalculationInput = statementInput(commonEquityMetric);
    const valuationInputsByKey: Partial<Record<EquityMetricKey, SourcedMetricCalculationInput[]>> = {
      pe: [marketCapCalculationInput, commonIncomeCalculationInput],
      ps: [marketCapCalculationInput, revenueCalculationInput],
      pb: [marketCapCalculationInput, commonEquityCalculationInput],
      ev_sales: [enterpriseValueCalculationInput, revenueCalculationInput],
      ev_operating_income: [enterpriseValueCalculationInput, operatingIncomeCalculationInput],
      fcf_yield: [freeCashFlowCalculationInput, marketCapCalculationInput],
      earnings_yield: [commonIncomeCalculationInput, marketCapCalculationInput],
    };
    const transparentValuationMetrics = valuationMetrics.map((metric) => ({
      ...metric,
      inputs: valuationInputsByKey[metric.key] ?? [],
    }));
    const marketCapMetric: SourcedMetric = {
      key: "market_cap",
      label: "Market capitalization",
      value: valuation.marketCap,
      unit: market.prices.valuationInput.currency,
      currency: market.prices.valuationInput.currency,
      periodicity: "instant",
      periodEnd: snapshotDate,
      sourceIds: valuationSourceIds,
      // FX is applied only to statement denominators and EV adjustments. The
      // RHJ valuation price and SEC class-matched share count already share the
      // market-cap calculation's basis, so an available FX table must not imply
      // that market capitalization itself was currency-converted.
      qualityFlags: valuation.qualityFlags.filter((flag) => flag !== "currency_conversion"),
      formula: "matched underlying/ADR valuation price × basis-adjusted shares",
      unavailableReason: valuation.marketCap ? null : valuation.unavailableReason,
      inputs: [quoteCalculationInput, sharesCalculationInput],
    };
    const enterpriseValueMetric: SourcedMetric = {
      key: "enterprise_value",
      label: "Enterprise value",
      value: valuation.enterpriseValue,
      unit: market.prices.valuationInput.currency,
      currency: market.prices.valuationInput.currency,
      periodicity: "instant",
      periodEnd: snapshotDate,
      sourceIds: [
        ...new Set([
          ...valuationSourceIds,
          ...financialSources(debtSourceIds),
          ...financialSources(eligibleCash?.sourceIds ?? []),
          ...financialSources(preferredEquity?.sourceIds ?? []),
          ...financialSources(noncontrollingInterest?.sourceIds ?? []),
        ]),
      ].slice(0, 30),
      qualityFlags: valuation.qualityFlags,
      formula: "market cap + debt + preferred equity + noncontrolling interest - eligible cash",
      unavailableReason: valuation.enterpriseValue ? null : valuation.enterpriseValueUnavailableReason,
      inputs: [
        marketCapCalculationInput,
        debtCalculationInput,
        preferredCalculationInput,
        noncontrollingCalculationInput,
        cashCalculationInput,
      ],
    };
    const metrics = [...baseMetrics, marketCapMetric, enterpriseValueMetric, ...transparentValuationMetrics];
    const usedSourceIds = new Set([
      ...metrics.flatMap((metric) => metric.sourceIds),
      ...market.sources.map((source) => source.id),
      ...(fx ? [fx.source.id] : []),
    ]);
    const knownSources = await this.repository.listSources(securityId);
    const sourceRefs = [
      ...new Map(
        [
          ...knownSources.filter(
            (source) =>
              usedSourceIds.has(source.id) ||
              source.id.startsWith("rhj-asset:") ||
              source.id.startsWith("identity-resolution:"),
          ),
          ...market.sources,
          ...(fx ? [fx.source] : []),
        ].map((source) => [source.id, source]),
      ).values(),
    ];
    const snapshot: MetricSnapshotUpsert = {
      securityId,
      issuerId,
      asOf: now,
      prices: market.prices,
      sharesValue: shares?.value ?? null,
      sharesSourceId: shares?.sourceIds[0] ?? null,
      sharesAsOf: shares?.periodEnd ?? null,
      marketCap: valuation.marketCap,
      enterpriseValue: valuation.enterpriseValue,
      metrics: Object.fromEntries(metrics.map((metric) => [metric.key, metric.value])),
      metricDetails: Object.fromEntries(metrics.map((metric) => [metric.key, metric])),
      warnings: [
        ...market.warnings,
        ...(valuation.unavailableReason
          ? [
              {
                code: valuation.unavailableReason,
                message: "Market capitalization is unavailable because its required inputs are not defensible.",
              },
            ]
          : []),
        ...(needsFx && !fx
          ? [
              {
                code: "currency_mismatch",
                message:
                  "Financial multiples requiring cross-currency conversion are unavailable because a current ECB rate was not indexed.",
              },
            ]
          : []),
      ],
      sourceRefs,
      fxValue: fx?.factor ?? null,
      fxSourceId: fx?.source.id ?? null,
      calculatorVersion: METRIC_CALCULATOR_VERSION,
    };
    await this.repository.upsertMetricSnapshot(snapshot);
    return snapshot;
  }
}
