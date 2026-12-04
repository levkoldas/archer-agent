/**
 * Complete step-level tool-group registry (§9.3, §36).
 *
 * Robinhood Chain is the default capability plane: the chain read/quote tools
 * below are first-class members of their groups and are mapped explicitly,
 * independently of any Robinhood brokerage state. Brokerage groups are
 * populated from the reviewed Robinhood MCP tool policy and are automatically
 * intersected with the tools actually present in the run — a persisted
 * "connected" row alone never puts brokerage tools in front of the model; only
 * a successfully initialized run-scoped MCP session does.
 *
 * The returned map is complete over `ToolGroup` and is built without casts:
 * every group is assigned an explicit array, so `createRobinhoodAgent`'s
 * `prepareStep()` never drops the chain tools from `activeTools` (the previous
 * implementation built a brokerage-only map and cast it to
 * `Record<ToolGroup, string[]>`, which made the chain groups resolve to empty
 * and silently omitted the chain surface on the default step).
 */
import type { ToolSet } from "ai";
import type { ToolGroup } from "@robinhood-agent/agent";
import { toolsForGroup } from "@robinhood-agent/robinhood";

/** First-class chain-plane group members (never derived from brokerage state). */
const CHAIN_TOOL_GROUPS: Readonly<Record<ToolGroup, readonly string[]>> = {
  connection_read: [],
  // Brokerage groups are populated from @robinhood-agent/robinhood in
  // buildCompleteToolGroups; these placeholders are never returned as-is.
  account_read: [],
  market_read: [],
  portfolio_read: [],
  watchlist_read: [],
  watchlist_mutation: [],
  scanner_read: [],
  scanner_mutation: [],
  equity_read: [],
  token_analysis_read: ["analyze_robinhood_token", "get_robinhood_token_analysis", "get_robinhood_token_analysis_section"],
  equity_research_read: [
    "search_equity_research",
    "get_equity_research_overview",
    "get_equity_financials",
    "get_equity_metrics",
    "get_equity_filings",
    "get_equity_filing_excerpt",
    "get_equity_events",
    "compare_equities",
    "screen_equities",
    "get_equity_peers",
    "get_equity_research_sources",
    "request_equity_research_brief",
  ],
  equity_preview: [],
  option_read: [],
  option_preview: [],
  crypto_read: [],
  crypto_preview: [],
  trade_proposal: [],
  trade_cancel_proposal: [],

  // Robinhood Chain plane — available whenever the chain services are
  // available, regardless of brokerage connection state.
  chain_network_read: ["getChainNetworkStatus"],
  chain_wallet_read: ["getWalletEthBalance", "getWalletTokenBalances"],
  chain_asset_read: ["listStockTokenAssets", "findWorkspaceCommunityTokens"],
  chain_stock_read: [
    "getStockTokenPrice",
    "showStockTokenChart",
    "listPendingCorporateActions",
    "listCorporateActions",
  ],
  chain_market_data_read: ["getMarketPrice"],
  chain_contract_read: ["readVerifiedContract", "readUnverifiedContract"],
  chain_defi_read: [
    "getSwapQuotes",
    "getStockTokenSwapQuotes",
    "getBridgeQuotes",
    "getMorphoMarkets",
    "getMorphoMarketState",
    "getMorphoPosition",
    "getMorphoSupplyQuote",
    "getMorphoWithdrawQuote",
    "getMorphoBorrowQuote",
    "getMorphoRepayQuote",
    "getPerpsMarkets",
    "getPerpsAccount",
  ],
  chain_transfer_preview: ["transferNative", "transferErc20"],

  // These previews have no standalone tools. Chain transaction side effects
  // flow through application-owned intents and wallet approval.
  chain_swap_preview: [],
  chain_bridge_preview: [],
  chain_lending_preview: [],
  chain_perps_preview: [],
  chain_contract_preview: [],
  // These tools only create or discard a workspace draft; they never sign or broadcast.
  chain_deploy_preview: ["prepare_robinhood_chain_token_launch", "cancel_token_launch_draft"],
  chain_aa_preview: [],

  // Application-owned chain controls remain explicitly grouped so step
  // narrowing cannot expose them by omission.
  chain_action_status: ["chainConnectionStatus", "listPendingChainApprovals", "getChainActionStatus", "get_token_launch_status"],
  chain_action_proposal: ["proposeChainAction"],
  // A2A remote-agent delegation (§16.1): semantically distinct from MCP
  // connection_read; never merged into it.
  agent_delegation: [],
};

/**
 * Build the complete `Record<ToolGroup, string[]>` for one run. Every entry is
 * intersected with the tools actually supplied to the agent, so entries can
 * never reference tools that are absent from the run (e.g. brokerage tools
 * when no MCP session was established).
 */
export function buildCompleteToolGroups(tools: ToolSet): Record<ToolGroup, string[]> {
  const available = new Set<string>(Object.keys(tools));
  const intersect = (names: readonly string[]): string[] => names.filter((name) => available.has(name));
  const groups: Record<ToolGroup, string[]> = {
    connection_read: [...available].filter((name) => name.startsWith("mcp__")),
    agent_delegation: [...available].filter((name) => name.startsWith("a2a__")),
    account_read: intersect([...toolsForGroup("account_read"), "brokerageConnectionStatus", "listPendingApprovals"]),
    market_read: intersect(toolsForGroup("market_read")),
    portfolio_read: intersect(toolsForGroup("portfolio_read")),
    watchlist_read: intersect(toolsForGroup("watchlist_read")),
    watchlist_mutation: intersect(toolsForGroup("watchlist_mutation")),
    scanner_read: intersect(toolsForGroup("scanner_read")),
    scanner_mutation: intersect(toolsForGroup("scanner_mutation")),
    equity_read: intersect(toolsForGroup("equity_read")),
    token_analysis_read: intersect(CHAIN_TOOL_GROUPS.token_analysis_read),
    equity_research_read: intersect(CHAIN_TOOL_GROUPS.equity_research_read),
    equity_preview: intersect(toolsForGroup("equity_preview")),
    option_read: intersect(toolsForGroup("option_read")),
    option_preview: intersect(toolsForGroup("option_preview")),
    crypto_read: intersect(toolsForGroup("crypto_read")),
    crypto_preview: intersect(toolsForGroup("crypto_preview")),
    trade_proposal: intersect([...toolsForGroup("trade_proposal"), "proposeTradeIntent"]),
    trade_cancel_proposal: intersect([...toolsForGroup("trade_cancel_proposal"), "proposeCancelIntent"]),
    chain_network_read: intersect(CHAIN_TOOL_GROUPS.chain_network_read),
    chain_wallet_read: intersect(CHAIN_TOOL_GROUPS.chain_wallet_read),
    chain_asset_read: intersect(CHAIN_TOOL_GROUPS.chain_asset_read),
    chain_stock_read: intersect(CHAIN_TOOL_GROUPS.chain_stock_read),
    chain_market_data_read: intersect(CHAIN_TOOL_GROUPS.chain_market_data_read),
    chain_contract_read: intersect(CHAIN_TOOL_GROUPS.chain_contract_read),
    chain_defi_read: intersect(CHAIN_TOOL_GROUPS.chain_defi_read),
    chain_transfer_preview: intersect(CHAIN_TOOL_GROUPS.chain_transfer_preview),
    chain_swap_preview: intersect(CHAIN_TOOL_GROUPS.chain_swap_preview),
    chain_bridge_preview: intersect(CHAIN_TOOL_GROUPS.chain_bridge_preview),
    chain_lending_preview: intersect(CHAIN_TOOL_GROUPS.chain_lending_preview),
    chain_perps_preview: intersect(CHAIN_TOOL_GROUPS.chain_perps_preview),
    chain_contract_preview: intersect(CHAIN_TOOL_GROUPS.chain_contract_preview),
    chain_deploy_preview: intersect(CHAIN_TOOL_GROUPS.chain_deploy_preview),
    chain_aa_preview: intersect(CHAIN_TOOL_GROUPS.chain_aa_preview),
    chain_action_status: intersect(CHAIN_TOOL_GROUPS.chain_action_status),
    chain_action_proposal: intersect(CHAIN_TOOL_GROUPS.chain_action_proposal),
  };
  const membership = new Map<string, ToolGroup[]>();
  for (const [group, names] of Object.entries(groups) as [ToolGroup, string[]][]) {
    for (const name of names) membership.set(name, [...(membership.get(name) ?? []), group]);
  }
  for (const name of available) {
    const assigned = membership.get(name) ?? [];
    if (assigned.length !== 1) {
      throw new Error(`Runtime tool ${name} must belong to exactly one security-aware group; found ${assigned.length}`);
    }
  }
  return groups;
}


