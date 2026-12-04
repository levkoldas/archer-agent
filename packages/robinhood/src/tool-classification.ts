/**
 * Versioned classification seed for Robinhood Trading MCP tools (§10.5).
 * Discovery is the runtime source of truth; this map decides whether a
 * discovered tool may be exposed to the model and which application wrapper
 * owns side-effecting tools.
 */

export type McpToolRisk = "read" | "preview" | "side_effect" | "blocked";
export type ToolGroup =
  | "account_read"
  | "market_read"
  | "portfolio_read"
  | "watchlist_read"
  | "watchlist_mutation"
  | "scanner_read"
  | "scanner_mutation"
  | "equity_read"
  | "equity_preview"
  | "option_read"
  | "option_preview"
  | "crypto_read"
  | "crypto_preview"
  | "trade_proposal"
  | "trade_cancel_proposal";

type ReviewedMcpTool = {
  risk: McpToolRisk;
  group: ToolGroup;
  exposeToAgent: boolean;
  applicationWrapper?: string;
  rationale: string;
};

export type DiscoveredMcpTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
};

export type ClassifiedMcpTool = DiscoveredMcpTool & {
  classification: ReviewedMcpTool;
  reviewed: boolean;
};

const read = (group: ToolGroup, rationale: string): ReviewedMcpTool => ({
  risk: "read",
  group,
  exposeToAgent: true,
  rationale,
});
const app = (
  group: ToolGroup,
  risk: "preview" | "side_effect",
  wrapper: string,
  rationale: string,
): ReviewedMcpTool => ({ risk, group, exposeToAgent: false, applicationWrapper: wrapper, rationale });
const mutation = (group: ToolGroup, wrapper: string, rationale: string): ReviewedMcpTool =>
  app(group, "side_effect", wrapper, rationale);

export const reviewedRobinhoodMcpTools: Readonly<Record<string, ReviewedMcpTool>> = Object.freeze({
  // READ_ACCOUNT
  get_accounts: read("account_read", "Account metadata is read-only brokerage state."),
  get_portfolio: read("portfolio_read", "Portfolio state is read-only and remains brokerage-authoritative."),
  get_realized_pnl: read("account_read", "Realized P&L is read-only brokerage state."),
  get_pnl_trade_history: read("account_read", "P&L trade history is read-only brokerage state."),
  search: read("market_read", "Robinhood search is a read-only discovery operation."),

  // READ_WATCHLIST
  get_watchlists: read("watchlist_read", "Watchlist retrieval is read-only."),
  get_watchlist_items: read("watchlist_read", "Watchlist retrieval is read-only."),
  get_option_watchlist: read("watchlist_read", "Watchlist retrieval is read-only."),
  get_popular_watchlists: read("watchlist_read", "Popular watchlists are read-only."),

  // MUTATE_WATCHLIST
  create_watchlist: mutation(
    "watchlist_mutation",
    "createWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),
  update_watchlist: mutation(
    "watchlist_mutation",
    "updateWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),
  follow_watchlist: mutation(
    "watchlist_mutation",
    "followWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),
  unfollow_watchlist: mutation(
    "watchlist_mutation",
    "unfollowWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),
  add_to_watchlist: mutation(
    "watchlist_mutation",
    "addToWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),
  remove_from_watchlist: mutation(
    "watchlist_mutation",
    "removeFromWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),
  add_option_to_watchlist: mutation(
    "watchlist_mutation",
    "addOptionToWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),
  remove_option_from_watchlist: mutation(
    "watchlist_mutation",
    "removeOptionFromWatchlist",
    "Brokerage watchlist mutation is application-owned.",
  ),

  // READ_MARKET
  get_equity_historicals: read("market_read", "Market data retrieval is read-only."),
  get_equity_fundamentals: read("market_read", "Market data retrieval is read-only."),
  get_financials: read("market_read", "Issuer financial data retrieval is read-only."),
  get_equity_price_book: read("market_read", "Market data retrieval is read-only."),
  get_equity_technical_indicators: read("market_read", "Market data retrieval is read-only."),
  get_earnings_results: read("market_read", "Market data retrieval is read-only."),
  get_earnings_calendar: read("market_read", "Market data retrieval is read-only."),
  get_indexes: read("market_read", "Index retrieval is read-only."),
  get_index_quotes: read("market_read", "Index quote retrieval is read-only."),

  // READ_EQUITY
  get_equity_positions: read("equity_read", "Position retrieval is read-only."),
  get_equity_tax_lots: read("equity_read", "Tax-lot retrieval is read-only."),
  get_equity_quotes: read("equity_read", "Quote retrieval is read-only."),
  get_equity_orders: read("equity_read", "Order-history retrieval is read-only."),
  get_equity_tradability: read("equity_read", "Tradability retrieval is read-only."),

  // PREVIEW/PLACE/CANCEL_EQUITY
  review_equity_order: app(
    "equity_preview",
    "preview",
    "reviewEquityOrder",
    "Trade review is invoked only by the application-owned preview service.",
  ),
  place_equity_order: mutation(
    "trade_proposal",
    "placeEquityOrder",
    "Raw order placement is never exposed to the model.",
  ),
  cancel_equity_order: mutation(
    "trade_cancel_proposal",
    "cancelEquityOrder",
    "Cancellation is an application-owned financial side effect.",
  ),

  // READ_OPTION
  get_option_level_upgrade_info: read("option_read", "Option-level information is read-only."),
  get_option_historicals: read("option_read", "Options market data is read-only."),
  get_option_chains: read("option_read", "Options chain retrieval is read-only."),
  get_option_instruments: read("option_read", "Option instrument retrieval is read-only."),
  get_option_quotes: read("option_read", "Option quote retrieval is read-only."),
  get_option_positions: read("option_read", "Option position retrieval is read-only."),
  get_option_orders: read("option_read", "Option order-history retrieval is read-only."),

  // PREVIEW/PLACE/CANCEL_OPTION
  review_option_order: app(
    "option_preview",
    "preview",
    "reviewOptionOrder",
    "Options review is invoked only by the application-owned preview service.",
  ),
  place_option_order: mutation(
    "trade_proposal",
    "placeOptionOrder",
    "Raw options placement is never exposed to the model.",
  ),
  cancel_option_order: mutation(
    "trade_cancel_proposal",
    "cancelOptionOrder",
    "Options cancellation is an application-owned financial side effect.",
  ),

  // READ_CRYPTO
  get_currency_pairs: read("crypto_read", "Crypto currency-pair retrieval is read-only."),
  get_crypto_quotes: read("crypto_read", "Crypto quote retrieval is read-only."),
  get_crypto_positions: read("crypto_read", "Crypto position retrieval is read-only."),
  get_crypto_orders: read("crypto_read", "Crypto order-history retrieval is read-only."),

  // PREVIEW/PLACE/CANCEL_CRYPTO
  preview_crypto_order: app(
    "crypto_preview",
    "preview",
    "previewCryptoOrder",
    "Crypto preview is invoked only by the application-owned preview service.",
  ),
  place_crypto_order: mutation(
    "trade_proposal",
    "placeCryptoOrder",
    "Raw crypto placement is never exposed to the model.",
  ),
  cancel_crypto_order: mutation(
    "trade_cancel_proposal",
    "cancelCryptoOrder",
    "Crypto cancellation is an application-owned financial side effect.",
  ),

  // READ_SCANNER
  get_scans: read("scanner_read", "Scanner retrieval is read-only."),
  get_scanner_filter_specs: read("scanner_read", "Scanner metadata is read-only."),
  run_scan: read("scanner_read", "Running a scan reads market data without a financial side effect."),

  // MUTATE_SCANNER
  create_scan: mutation("scanner_mutation", "createScan", "Saved scanner mutation is application-owned."),
});

const rawFinancialMutation = /(?:place|submit|cancel|replace|modify).*order/i;
const mutatingReadInput =
  /(?:privateKey|seed|signature|signedTransaction|transaction|calldata|recipient|destination|amount|quantity|notional|side|order|write|mutation|broadcast|approval)/i;

function schemaContainsMutationField(value: unknown, depth = 0): boolean {
  if (depth > 16 || !value || typeof value !== "object") return depth > 16;
  return Object.entries(value as Record<string, unknown>).some(
    ([key, child]) => mutatingReadInput.test(key) || schemaContainsMutationField(child, depth + 1),
  );
}

export function classifyDiscoveredMcpTools(
  discovered: readonly DiscoveredMcpTool[],
  registry: Readonly<Record<string, ReviewedMcpTool>> = reviewedRobinhoodMcpTools,
): ClassifiedMcpTool[] {
  return discovered.map((tool) => {
    const reviewed = registry[tool.name];
    if (!reviewed) {
      return {
        ...tool,
        reviewed: false,
        classification: {
          risk: "blocked",
          group: "account_read",
          exposeToAgent: false,
          rationale: "Unknown MCP tools are denied until explicitly reviewed.",
        },
      };
    }
    if (
      reviewed.risk === "read" &&
      (tool.annotations?.["readOnlyHint"] === false ||
        tool.annotations?.["destructiveHint"] === true ||
        schemaContainsMutationField(tool.inputSchema))
    ) {
      return {
        ...tool,
        reviewed: true,
        classification: {
          ...reviewed,
          risk: "blocked",
          exposeToAgent: false,
          rationale: "The discovered read definition contains mutation or destructive signals and is denied.",
        },
      };
    }
    if (rawFinancialMutation.test(tool.name)) {
      return {
        ...tool,
        reviewed: true,
        classification: {
          ...reviewed,
          exposeToAgent: false,
          rationale: `${reviewed.rationale} Raw financial mutations remain unavailable to the LLM.`,
        },
      };
    }
    if (reviewed.risk === "side_effect" && !reviewed.applicationWrapper) {
      return {
        ...tool,
        reviewed: true,
        classification: {
          ...reviewed,
          risk: "blocked",
          exposeToAgent: false,
          rationale: "Side effects require an application-owned wrapper before use.",
        },
      };
    }
    return { ...tool, reviewed: true, classification: reviewed };
  });
}

/** Tools that may be exposed to the model in a given step group (§9.3). */
export function toolsForGroup(group: ToolGroup): string[] {
  return Object.entries(reviewedRobinhoodMcpTools)
    .filter(([, policy]) => policy.group === group && policy.exposeToAgent)
    .map(([name]) => name);
}

