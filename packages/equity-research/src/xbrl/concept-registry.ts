import { z } from "zod";
import { equityMetricKeySchema, type EquityMetricKey } from "@robinhood-agent/shared";

export const CONCEPT_REGISTRY_VERSION = "2026-08-28.4";

const canonicalMetricDefinitionSchema = z.object({
  key: equityMetricKeySchema,
  label: z.string(),
  statement: z.enum(["income", "balance", "cash_flow", "shares"]),
  periodType: z.enum(["duration", "instant"]),
  acceptedUnits: z.array(z.string()),
  concepts: z.array(
    z.object({ taxonomy: z.enum(["us-gaap", "ifrs-full", "dei"]), name: z.string(), priority: z.number().int() }),
  ),
  forms: z.array(z.string()),
  applicability: z.array(z.enum(["industrial", "bank", "insurer", "reit", "foreign"])),
  signPolicy: z.enum(["as_filed", "cash_outflow_positive", "custom"]),
});
export type CanonicalMetricDefinition = z.infer<typeof canonicalMetricDefinitionSchema>;

const DURATION_FORMS = ["10-K", "10-K/A", "10-Q", "10-Q/A", "20-F", "20-F/A", "40-F", "40-F/A"];
const DEFAULT_APPLICABILITY = ["industrial", "foreign"] as const;
const BROAD_APPLICABILITY = ["industrial", "bank", "insurer", "reit", "foreign"] as const;

function metric(
  key: EquityMetricKey,
  label: string,
  statement: CanonicalMetricDefinition["statement"],
  periodType: CanonicalMetricDefinition["periodType"],
  units: string[],
  concepts: Array<["us-gaap" | "ifrs-full" | "dei", string]>,
  signPolicy: CanonicalMetricDefinition["signPolicy"] = "as_filed",
  applicability: CanonicalMetricDefinition["applicability"] = [...DEFAULT_APPLICABILITY],
): CanonicalMetricDefinition {
  return canonicalMetricDefinitionSchema.parse({
    key,
    label,
    statement,
    periodType,
    acceptedUnits: units,
    concepts: concepts.map(([taxonomy, name], priority) => ({ taxonomy, name, priority })),
    forms: DURATION_FORMS,
    applicability,
    signPolicy,
  });
}

export const canonicalMetricRegistry: readonly CanonicalMetricDefinition[] = Object.freeze([
  metric(
    "revenue",
    "Revenue",
    "income",
    "duration",
    ["USD"],
    [
      ["us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"],
      ["us-gaap", "SalesRevenueNet"],
      ["us-gaap", "Revenues"],
      ["ifrs-full", "Revenue"],
    ],
  ),
  metric(
    "cost_of_revenue",
    "Cost of revenue",
    "income",
    "duration",
    ["USD"],
    [
      ["us-gaap", "CostOfRevenue"],
      ["us-gaap", "CostOfGoodsAndServicesSold"],
      ["us-gaap", "CostOfGoodsSold"],
      ["us-gaap", "CostOfServices"],
      ["us-gaap", "CostOfGoodsAndServiceExcludingDepreciationDepletionAndAmortization"],
    ],
  ),
  metric("gross_profit", "Gross profit", "income", "duration", ["USD"], [["us-gaap", "GrossProfit"]]),
  metric(
    "operating_income",
    "Operating income",
    "income",
    "duration",
    ["USD"],
    [
      ["us-gaap", "OperatingIncomeLoss"],
      ["ifrs-full", "ProfitLossFromOperatingActivities"],
    ],
  ),
  metric(
    "net_income",
    "Net income",
    "income",
    "duration",
    ["USD"],
    [
      ["us-gaap", "NetIncomeLoss"],
      ["us-gaap", "ProfitLoss"],
      ["ifrs-full", "ProfitLoss"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "net_income_common",
    "Net income available to common",
    "income",
    "duration",
    ["USD"],
    [
      ["us-gaap", "NetIncomeLossAvailableToCommonStockholdersBasic"],
      ["ifrs-full", "ProfitLossAttributableToOwnersOfParent"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "eps_basic",
    "Basic EPS",
    "income",
    "duration",
    ["USD/shares", "USD / shares"],
    [
      ["us-gaap", "EarningsPerShareBasic"],
      ["ifrs-full", "BasicEarningsLossPerShare"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "eps_diluted",
    "Diluted EPS",
    "income",
    "duration",
    ["USD/shares", "USD / shares"],
    [
      ["us-gaap", "EarningsPerShareDiluted"],
      ["ifrs-full", "DilutedEarningsLossPerShare"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "weighted_shares_basic",
    "Weighted average shares",
    "shares",
    "duration",
    ["shares"],
    [["us-gaap", "WeightedAverageNumberOfSharesOutstandingBasic"]],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "weighted_shares_diluted",
    "Diluted weighted shares",
    "shares",
    "duration",
    ["shares"],
    [["us-gaap", "WeightedAverageNumberOfDilutedSharesOutstanding"]],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "cash",
    "Cash and cash equivalents",
    "balance",
    "instant",
    ["USD"],
    [
      ["us-gaap", "CashAndCashEquivalentsAtCarryingValue"],
      ["us-gaap", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
      ["ifrs-full", "CashAndCashEquivalents"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric("current_assets", "Current assets", "balance", "instant", ["USD"], [["us-gaap", "AssetsCurrent"]]),
  metric(
    "current_liabilities",
    "Current liabilities",
    "balance",
    "instant",
    ["USD"],
    [["us-gaap", "LiabilitiesCurrent"]],
  ),
  metric(
    "assets",
    "Assets",
    "balance",
    "instant",
    ["USD"],
    [
      ["us-gaap", "Assets"],
      ["ifrs-full", "Assets"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "liabilities",
    "Liabilities",
    "balance",
    "instant",
    ["USD"],
    [
      ["us-gaap", "Liabilities"],
      ["ifrs-full", "Liabilities"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "equity",
    "Stockholders' equity",
    "balance",
    "instant",
    ["USD"],
    [
      ["us-gaap", "StockholdersEquity"],
      ["ifrs-full", "EquityAttributableToOwnersOfParent"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "preferred_equity",
    "Preferred equity",
    "balance",
    "instant",
    ["USD"],
    [
      ["us-gaap", "PreferredStockValue"],
      ["us-gaap", "PreferredStockValueOutstanding"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "noncontrolling_interest",
    "Noncontrolling interest",
    "balance",
    "instant",
    ["USD"],
    [["us-gaap", "NonredeemableNoncontrollingInterest"]],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "short_term_debt",
    "Current debt and lease obligations",
    "balance",
    "instant",
    ["USD"],
    [
      ["us-gaap", "DebtCurrent"],
      ["us-gaap", "ShortTermBorrowings"],
      ["us-gaap", "LongTermDebtCurrent"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "long_term_debt",
    "Long-term debt",
    "balance",
    "instant",
    ["USD"],
    [
      ["us-gaap", "LongTermDebtNoncurrent"],
      ["us-gaap", "LongTermDebtAndCapitalLeaseObligations"],
    ],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
  metric(
    "operating_cash_flow",
    "Operating cash flow",
    "cash_flow",
    "duration",
    ["USD"],
    [
      ["us-gaap", "NetCashProvidedByUsedInOperatingActivities"],
      ["ifrs-full", "CashFlowsFromUsedInOperatingActivities"],
    ],
  ),
  metric(
    "capital_expenditure",
    "Capital expenditure",
    "cash_flow",
    "duration",
    ["USD"],
    [
      ["us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment"],
      ["us-gaap", "PaymentsToAcquireProductiveAssets"],
    ],
    "cash_outflow_positive",
  ),
  metric(
    "share_repurchases",
    "Share repurchases",
    "cash_flow",
    "duration",
    ["USD"],
    [["us-gaap", "PaymentsForRepurchaseOfCommonStock"]],
    "cash_outflow_positive",
  ),
  metric(
    "dividends_paid",
    "Dividends paid",
    "cash_flow",
    "duration",
    ["USD"],
    [["us-gaap", "PaymentsOfDividends"]],
    "cash_outflow_positive",
  ),
  metric(
    "shares_outstanding",
    "Shares outstanding",
    "shares",
    "instant",
    ["shares"],
    [["dei", "EntityCommonStockSharesOutstanding"]],
    "as_filed",
    [...BROAD_APPLICABILITY],
  ),
]);

export const conceptAllowlist: ReadonlySet<string> = new Set(
  canonicalMetricRegistry.flatMap((definition) =>
    definition.concepts.map((concept) => `${concept.taxonomy}:${concept.name}`),
  ),
);

