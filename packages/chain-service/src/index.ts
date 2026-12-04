/**
 * Chain execution service (§4.3). Owns every state-changing application
 * workflow on the Robinhood Chain plane: proposal snapshots, normalization,
 * simulation, policy, approval, signature preparation, wallet handoff, AA
 * execution, delegated execution, idempotency, submission, reconciliation,
 * bridge reconciliation, finality tracking, audit events and automation
 * execution. The LLM never calls low-level sendTransaction directly.
 */

export { chainApprovalDigest, canonicalSerialize, hashHex, planInputHash } from "./digest.js";
export type { ChainApprovalMaterial } from "./digest.js";
export { evaluateEligibility, requireEligibility } from "./eligibility.js";
export type { ChainRestrictedCapability } from "./eligibility.js";
export {
  chainPolicyUpdateSchema,
  currentChainPolicy,
  evaluateChainPolicy,
  policyHash,
  policySnapshot,
  recordPolicyDenial,
  updateChainPolicy,
} from "./policy.js";
export type { ChainPolicyClass, PolicyDenial } from "./policy.js";
export {
  approveChainAction,
  createChainActionIntent,
  createChainActionIntentInTransaction,
  createChainActionIntentFromProposal,
  expirePendingChainApprovals,
  getChainActionIntent,
  getChainActionIntentByIdempotencyKey,
  listChainActionActivity,
  listPendingChainApprovals,
  prepareChainAction,
  refreshChainAction,
  rejectChainAction,
} from "./intents.js";
export type { ChainActionInput, ChainActionIntentRow, ChainServiceTransaction, PrepareChainActionContext } from "./intents.js";
export { createChainProposal, expireChainProposals } from "./proposals.js";
export type { CreateChainProposalInput } from "./proposals.js";
export { deriveActionFacts } from "./facts.js";
export type { ActionFacts } from "./facts.js";
export { classifyActionRisk, requiredFinalityForRisk } from "./risk.js";
export type { ChainRiskClass } from "./risk.js";
export { simulateExecutionPlan } from "./simulation.js";
export type { SimulationEvidence } from "./simulation.js";
export { revalidateBeforeSigning } from "./revalidation.js";
export { resolveExecutionCapability, resolveExternalWalletExecutionAccount } from "./capability.js";
export {
  commitSpendReservations,
  releaseSpendReservations,
  releaseTerminalSpendReservations,
  reservedSpendForPeriod,
  reserveSpend,
} from "./reservations.js";
export { recordExternalWalletSubmission, recordTypedDataRelay } from "./execution.js";
export { enqueueStartupChainReconciliation, reconcileChainAction } from "./reconciliation.js";
export { reconcileBridgeIntent, enqueueBridgeReconciliationSweep } from "./bridge-reconciliation.js";
export { disableChainSession, listChainSessions } from "./sessions.js";
export {
  createSmartAccountClient,
  prepareUserOperation,
  reconcileUserOperation,
  resolveSmartAccountSigner,
  smartAccountCapabilities,
} from "./smart-accounts.js";
export type { SmartAccountSignerProvider } from "./smart-accounts.js";
export { rejectUnstartedDelegatedAction } from "./delegated-execution.js";
export { evaluateChainAutomation } from "./automations.js";
export { refreshChainContractsAndTokens } from "./registry-refresh.js";
export {
  buildStocksOverviewPayload,
  getCachedStocksOverview,
  getStockTokenDexChartMarketByAddress,
  getStockTokenDexChartPayload,
  getStockTokenDexChartPayloadByAddress,
  getStockTokenReferenceAndDexMarket,
  getStockTokenReferenceAndDexMarketByAddress,
  rebuildStocksOverviewCache,
} from "./stock-token-overview.js";
export type {
  DexChartQuality,
  DexMarketStatus,
  StockTokenDexChartMarket,
  StockTokenDexCandle,
  StockTokenDexChartResponse,
  StockTokenOverviewRow,
  StocksOverviewResponse,
} from "./stock-token-overview.js";
export { resolveStockTokenQuery } from "./stock-token-lookup.js";
export type { StockTokenLookupResult } from "./stock-token-lookup.js";
export { CachedEquityMarketDataReader } from "./equity-research-market-data.js";
export * from "./token-analysis.js";
export { indexTokenAnalysisRun, reconcileTokenAnalyses, maintainTokenAnalyses } from "./token-analysis/maintenance.js";
export {
  pruneStockTokenDexCandles,
  refreshStockTokenDexPairs,
  sampleStockTokenDexMarket,
} from "./stock-token-dex-market.js";
export {
  buildStockTokenReferencePrice,
  buildStockTokenRhjPriceResponse,
  buildStockTokenRhjPriceUniverseResponse,
  getCachedStockTokenRhjPrice,
  getCachedStockTokenRhjPriceUniverse,
  isRhjQuoteFresh,
  sampleStockTokenRhjPrices,
} from "./stock-token-rhj-prices.js";
export type {
  RhjQuoteFreshness,
  StockTokenReferenceHealth,
  StockTokenRhjPriceResponse,
  StockTokenRhjPriceUniverseResponse,
} from "./stock-token-rhj-prices.js";
export {
  buildApprovalActionProposal,
  buildSwapActionProposal,
  formatBaseUnits,
  getStockTokenTradeBalances,
  providerFailureViews,
  quoteStockTokenTrade,
  requireTerminalSideCapability,
  resolveStockTokenTradeAsset,
  resolveStockTokenTradeCapability,
  TerminalTradeError,
} from "./stock-token-trading.js";
export type {
  CanonicalStockToken,
  QuoteStockTokenTradeInput,
  StockTokenAssetLookup,
  StockTokenReferenceSnapshot,
  StockTokenTradeBalances,
  StockTokenTradeProviderFailureView,
  StockTokenTradeQuote,
  StockTokenTradeSide,
  TerminalTradeErrorCode,
} from "./stock-token-trading.js";
export {
  acquireTerminalQuotePermit,
  assertQuoteFresh,
  getTerminalProviderDiagnostics,
  loadStoredTerminalQuote,
  newQuoteHandle,
  recordTerminalMetric,
  storeTerminalQuote,
  terminalFlowOwnedBy,
  terminalQuoteIntentIdempotencyKey,
  terminalQuoteMaterialHash,
  terminalQuoteReviewMaterial,
  verifyQuoteMaterial,
} from "./terminal-quotes.js";
export type { TerminalProviderDiagnostics } from "./terminal-quotes.js";
export type { QuoteTradeReviewMaterial, StoredTerminalActionProposal, StoredTerminalQuote } from "./terminal-quotes.js";
export { persistProviderPreflight } from "./preflight.js";
export {
  acknowledgeTokenLaunchTerms,
  cancelTokenLaunchDraft,
  expireTokenLaunchDrafts,
  findWorkspaceCommunityTokens,
  getTokenLaunchStatus,
  listTokenLaunches,
  markTokenLaunchSubmittedInTransaction,
  prepareTokenLaunch,
  quoteTokenLaunchBuy,
  revalidateTokenLaunchBeforeSigning,
  setTokenLaunchWatchlist,
  tokenLaunchFailureCode,
  tokenLaunchViewSchema,
  tokenLaunchWarnings,
  workspaceCommunityTokenSchema,
} from "./token-launch.js";
export type {
  ListTokenLaunchInput,
  PrepareTokenLaunchInput,
  TokenLaunchView,
  WorkspaceCommunityToken,
} from "./token-launch.js";
export { TokenLaunchError, tokenLaunchError, tokenLaunchErrorCodeSchema } from "./token-launch-errors.js";
export type { TokenLaunchErrorCode } from "./token-launch-errors.js";
export { prepareTokenLaunchComposer } from "./token-launch-composer.js";
export type { PreparedTokenLaunchComposer } from "./token-launch-composer.js";
export {
  createTokenLaunchStrategyProfile,
  getTokenLaunchStrategyProfile,
  listTokenLaunchStrategyProfiles,
  prepareTokenLaunchStrategyDeployment,
} from "./token-launch-strategies.js";
export {
  TOKEN_LAUNCH_TERMINAL_STATUSES,
  tokenLaunchTransitionAllowed,
  transitionTokenLaunch,
  transitionTokenLaunchInTransaction,
} from "./token-launch-state.js";
export type { TokenLaunchRow, TokenLaunchStatus } from "./token-launch-state.js";
export { reconcileTokenLaunch, reconcileTokenLaunchByPlan } from "./token-launch-reconciliation.js";
export type { TokenLaunchReconciliationOutcome } from "./token-launch-reconciliation.js";
export {
  recordTokenLaunchAttestationMetric,
  recordTokenLaunchMediaUploadMetric,
  recordTokenLaunchPolicyDeniedMetric,
  recordTokenLaunchPrepareMetric,
  recordTokenLaunchReceiptDurationMetric,
  recordTokenLaunchReceiptMismatchMetric,
  recordTokenLaunchReorgMetric,
  recordTokenLaunchRpcMetric,
  recordTokenLaunchSimulationMetric,
  recordTokenLaunchWalletSubmissionMetric,
  refreshTokenLaunchStatusGauges,
  tokenLaunchMetricNames,
} from "./token-launch-telemetry.js";
