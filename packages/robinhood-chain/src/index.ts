/**
 * Robinhood Chain plane (§4.2). Robinhood-specific and ecosystem-specific
 * implementations on top of the generic EVM substrate (`@robinhood-agent/
 * chain`). This package never depends on brokerage code; the brokerage MCP
 * remains an independent subsystem.
 */

export {
  ROBINHOOD_CHAIN_MAINNET_NETWORK,
  getEthereumClients,
  getRobinhoodChainClients,
  networkForChainId,
  robinhoodChainNetwork,
  robinhoodChainParentNetwork,
} from "./networks.js";
export {
  OFFICIAL_CONTRACT_REGISTRY,
  assertProtocolEnabled,
  entriesForChain,
  findRegistryEntry,
  isProtocolQuarantined,
  quarantineProtocol,
  registryEntryForProtocol,
  resolveUniswapDeploymentsFromRegistry,
  verifyContractRegistry,
} from "./registry.js";
export type { RegistryEntry } from "./registry.js";
export { ROBINHOOD_CHAIN_USDG, ROBINHOOD_CHAIN_WETH } from "./contracts.js";
export { getRobinhoodGasComponents, getRobinhoodL2BlockNumber, getSequencerHealth } from "./l2.js";
export type { RobinhoodGasComponents, SequencerHealth } from "./l2.js";
export {
  getStockToken,
  getStockTokenByAddress,
  getStockTokenByUid,
  listStockTokens,
  readStockTokenPositions,
  refreshStockTokenRegistry,
  shareEquivalentBalance,
  tokenValueUsd,
} from "./stock-tokens/index.js";
export { rhjClient } from "./stock-tokens/index.js";
export { getRhjUnderlyingQuote, listCorporateActions, listPendingCorporateActions } from "./stock-tokens/index.js";
export type { RhjStockTokenAsset, RhjStockTokenPrice, StockToken } from "./stock-tokens/index.js";
export {
  buildDexScreenerEmbedUrl,
  buildDexScreenerPairUrl,
  dexScreenerClient,
  DexScreenerClient,
  validateDexScreenerPairUrl,
} from "./dexscreener/index.js";
export type {
  DexScreenerClientOptions,
  DexScreenerPair,
  DexScreenerPairResponse,
  DexScreenerToken,
  DexScreenerTxnWindow,
} from "./dexscreener/index.js";
export { waitForPermit } from "./http/distributed-limiter.js";
export type { DistributedRateLimitBudget } from "./http/distributed-limiter.js";
export { RateLimitWaitError } from "./http/distributed-limiter.js";
export { blockscoutBlockNumber, blockscoutRpcUrl } from "./blockscout/index.js";
export { quoteSwaps } from "./swap/index.js";
export type {
  SwapApprovalRequirement,
  SwapProviderFailure,
  SwapQuote,
  SwapRequest,
  SwapRouterResult,
  UniswapDeploymentConfig,
} from "./swap/index.js";
export { getUniswapXOrderStatus, submitUniswapXOrder, uniswapTradingApiClient } from "./swap/index.js";
export { providerRateBudget } from "./swap/index.js";
export { executableBridgePlan, fastBridgeProviders, quoteBridges, readL1ToL2MessageState, readL2ToL1MessageState } from "./bridge/index.js";
export type { BridgeProvider, BridgeQuote, BridgeRequest, BridgeRouterResult } from "./bridge/index.js";
export {
  buildMorphoBluePlan,
  discoverMarketsFromApi,
  marketParamsFromSummary,
  readMarketState,
  readPositionState,
} from "./morpho.js";
export { lighterAdapter, arcusAdapter } from "./perps/index.js";
export type { PerpsCapabilities } from "./perps/index.js";
export { buildDynamicCapabilityReport } from "./capabilities.js";
export { getCachedPreflight, runProviderPreflight } from "./preflight.js";
export type { ProviderPreflightReport } from "./preflight.js";
export { providerCircuitState } from "./health.js";
export type { CircuitState } from "./health.js";
export { getChainStatus } from "./status.js";
export type { ChainStatus, NodeHealth } from "./status.js";
export * from "./token-launch/index.js";
export { applyUpgradeNotices, fetchUpgradeNotices } from "./upgrade-monitor.js";
export { Collector, assertedEvidence } from "./token-analysis/collector.js";
export { collectIdentity } from "./token-analysis/identity.js";
export { collectContract } from "./token-analysis/contract.js";
export { collectSecurity } from "./token-analysis/security.js";
export { collectSupply } from "./token-analysis/supply.js";
export { collectHolders } from "./token-analysis/holders.js";
export { collectActivity, decodeAnalysisEvents, readAnalysisLogRange } from "./token-analysis/activity.js";
export { collectMarkets } from "./token-analysis/markets.js";
export { collectLiquidity } from "./token-analysis/liquidity.js";
export { collectStockToken } from "./token-analysis/stock-token.js";
export { collectDefi } from "./token-analysis/defi.js";
export { collectContext } from "./token-analysis/context.js";
export { CoinGeckoHistoryClient } from "./coingecko/client.js";
export { loadAnalysisSourceRegistry, analysisSourceRegistrySchema } from "./token-analysis/source-registry.js";
export { tokenAnalysisCapabilities, discoverTokenAnalysisCapabilities } from "./token-analysis/capabilities.js";

export { collectAnalysisTrades } from "./token-analysis/trades.js";
