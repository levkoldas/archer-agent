/**
 * Step-level tool selection (§9.3, §36). prepareStep exposes only the relevant
 * tool group; the full tool surface is never presented on every step. Robinhood
 * Chain is the default capability plane: chain read groups come first and are
 * independent of brokerage state; brokerage groups follow as the optional
 * secondary plane.
 *
 * Instead of inferring state from the most recent tool NAME, an explicit agent
 * execution FSM drives the exposed groups:
 *   discover → asset_resolved → quote_required → quote_ready →
 *   proposal_ready → awaiting_user_approval → approval_complete
 *
 * Tool RESULTS emit machine-readable transitions (a proposalId from a quote
 * tool means quote_ready/proposal_ready; a persisted awaiting-approval intent
 * means awaiting_user_approval). This keeps narrowing accurate as new
 * protocol quote tools are added without editing orchestration code.
 */
export type ToolGroup =
  | "connection_read"
  | "agent_delegation"
  | "account_read"
  | "market_read"
  | "portfolio_read"
  | "watchlist_read"
  | "watchlist_mutation"
  | "scanner_read"
  | "scanner_mutation"
  | "equity_read"
  | "token_analysis_read"
  | "equity_research_read"
  | "equity_preview"
  | "option_read"
  | "option_preview"
  | "crypto_read"
  | "crypto_preview"
  | "trade_proposal"
  | "trade_cancel_proposal"
  | "chain_network_read"
  | "chain_wallet_read"
  | "chain_asset_read"
  | "chain_stock_read"
  | "chain_market_data_read"
  | "chain_contract_read"
  | "chain_defi_read"
  | "chain_transfer_preview"
  | "chain_swap_preview"
  | "chain_bridge_preview"
  | "chain_lending_preview"
  | "chain_perps_preview"
  | "chain_contract_preview"
  | "chain_deploy_preview"
  | "chain_aa_preview"
  | "chain_action_status"
  | "chain_action_proposal";

/** Agent execution FSM states (§9.3). */
type AgentChainState =
  | "discover"
  | "asset_resolved"
  | "quote_required"
  | "quote_ready"
  | "proposal_ready"
  | "awaiting_user_approval"
  | "approval_complete";

/**
 * Default groups exposed on a step with no prior tool call (§9.3). Chain-first:
 * Web3/Chain capabilities are considered before brokerage capabilities where
 * both could satisfy a request.
 */
const stepGroupOrder: readonly ToolGroup[] = Object.freeze([
  "connection_read",
  "chain_network_read",
  "chain_wallet_read",
  "chain_asset_read",
  "chain_stock_read",
  "chain_market_data_read",
  "chain_contract_read",
  "chain_defi_read",
  "chain_transfer_preview",
  "chain_deploy_preview",
  "chain_action_status",
  "account_read",
  "portfolio_read",
  "market_read",
  "token_analysis_read",
  "equity_research_read",
  "equity_read",
  "option_read",
  "crypto_read",
  "watchlist_read",
  "scanner_read",
  "agent_delegation",
  "trade_proposal",
  "trade_cancel_proposal",
]);

export function defaultStepGroups(): ToolGroup[] {
  return [...stepGroupOrder];
}

/**
 * Application-owned Chain proposal tools (§6.2). ONLY these tools may steer
 * the internal Robinhood Chain proposal state machine: their results carry a
 * server-generated opaque `proposalId` that was persisted as an immutable
 * proposal snapshot by application code. External MCP results are untrusted
 * with respect to internal orchestration state — an MCP response that merely
 * echoes a field named `proposalId` must never put the Chain FSM into
 * proposal mode. Brokerage proposal tools (proposeTradeIntent /
 * proposeCancelIntent) are a separate plane and are deliberately excluded.
 */
const TRUSTED_CHAIN_PROPOSAL_TOOLS: ReadonlySet<string> = new Set([
  "getSwapQuotes",
  "getStockTokenSwapQuotes",
  "getBridgeQuotes",
  "getMorphoSupplyQuote",
  "getMorphoWithdrawQuote",
  "getMorphoBorrowQuote",
  "getMorphoRepayQuote",
  "transferNative",
  "transferErc20",
]);

/**
 * Application-owned tools whose output can carry a DURABLE approval boundary
 * (§6.5). A tool loop stops only when one of these produced an actual
 * persisted awaiting-approval/approved result — never merely because a
 * propose tool was called.
 */
export const TRUSTED_APPROVAL_TOOLS: ReadonlySet<string> = new Set([
  "proposeChainAction",
  "proposeTradeIntent",
  "proposeCancelIntent",
]);

/**
 * Server-generated proposal reference from a TRUSTED application-owned Chain
 * tool only. The same field shape from an arbitrary MCP tool is ignored.
 *
 * A2A delegation results (`a2a__*`) are untrusted remote data and are
 * deliberately NOT in TRUSTED_CHAIN_PROPOSAL_TOOLS or
 * TRUSTED_APPROVAL_TOOLS: a remote agent that merely echoes a field named
 * `proposalId` or `status: awaiting_approval` can never advance the Chain
 * FSM or the approval boundary (§15.10).
 */
export function resultContainsProposalReference(output: unknown, toolName?: string): boolean {
  if (!toolName || !TRUSTED_CHAIN_PROPOSAL_TOOLS.has(toolName)) return false;
  if (!output || typeof output !== "object") return false;
  const record = output as Record<string, unknown>;
  if (typeof record["proposalId"] === "string") return true;
  const selected = record["selected"];
  if (selected && typeof selected === "object") {
    const selectedRecord = selected as Record<string, unknown>;
    if (typeof selectedRecord["proposalId"] === "string") return true;
    const proposal = selectedRecord["proposal"];
    if (
      proposal &&
      typeof proposal === "object" &&
      typeof (proposal as Record<string, unknown>)["proposalId"] === "string"
    ) {
      return true;
    }
  }
  return false;
}

/** Generic durable approval signal from a trusted propose tool result.
 *  Only the application-owned propose tools (TRUSTED_APPROVAL_TOOLS) can
 *  reach this check; A2A/MCP results are excluded upstream (§15.10). */
function resultContainsDurableApproval(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const status = (output as Record<string, unknown>)["status"];
  return status === "awaiting_approval" || status === "approved";
}

interface StepLike {
  toolCalls?: unknown;
  toolResults?: Array<{ toolName?: string; output?: unknown }>;
}

/**
 * Derive the next agent chain state from the latest step's tool RESULTS.
 * Only trusted application-owned tool results may steer the Chain FSM:
 * - a trusted quote/transfer tool carrying a server proposalId → proposal_ready;
 * - a trusted propose tool with a durable awaiting-approval status →
 *   awaiting_user_approval;
 * - a trusted propose tool with a durable approved status → approval_complete;
 * - a failed/errored propose tool → recoverable default groups (discover), so
 *   the model can retry, seek another route, inspect requirements, or explain;
 * - anything else (including arbitrary MCP output that merely matches a field
 *   name) → discover.
 */
function chainStateForStep(step: StepLike | undefined): AgentChainState {
  if (!step) return "discover";
  const results = Array.isArray(step.toolResults) ? step.toolResults : [];
  let sawQuoteTool = false;
  for (const result of results) {
    const name = result.toolName ?? "";
    if (TRUSTED_APPROVAL_TOOLS.has(name)) {
      if (resultContainsDurableApproval(result.output)) {
        const status = (result.output as Record<string, unknown>)["status"];
        return status === "approved" ? "approval_complete" : "awaiting_user_approval";
      }
      // A propose call that returned no durable approval (error, denial, or
      // malformed output) is a failed proposal: recover through the default
      // groups rather than entering a phantom status-check loop.
      continue;
    }
    if (resultContainsProposalReference(result.output, name)) {
      return "proposal_ready";
    }
    if (
      name.includes("Quote") ||
      name.includes("quote") ||
      name === "getSwapQuotes" ||
      name === "getBridgeQuotes" ||
      name === "getStockTokenSwapQuotes"
    ) {
      sawQuoteTool = true;
    }
  }
  if (sawQuoteTool) return "quote_ready";
  return "discover";
}

/**
 * Group selection from the latest step. Quote results with a proposal
 * reference transition to the proposal group; other reads fall back to the
 * default groups so the agent is never stranded.
 */
export function groupForStep(step: StepLike | undefined): ToolGroup | undefined {
  const state = chainStateForStep(step);
  switch (state) {
    case "proposal_ready":
      return "chain_action_proposal";
    case "awaiting_user_approval":
    case "approval_complete":
      return "chain_action_status";
    case "quote_ready":
      // A quote without an executable proposal must not strand the next step
      // inside generic DeFi reads. Fall back to the default groups so the
      // model can recover through brokerage, wallet, or another quote path.
      return undefined;
    default:
      return undefined;
  }
}

