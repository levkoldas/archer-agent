/**
 * Blockscout exports (§39). Blockscout remains the free onchain data source
 * for contract metadata, balances, transfers, transactions, approvals and
 * explorer functionality — it is NOT a Stock Token market-price source.
 * Stock Token reference prices come from Robinhood RHJ; DEX market data comes
 * from DEX Screener. The Stock Token oracle feed reader (`feeds.ts`) and the
 * feed-directory discovery module (`feed-directory.ts`) were removed with the
 * zero-Chainlink migration; the only remaining consumer is the provider
 * preflight (block height + RPC URL).
 */
export { blockscoutBlockNumber, blockscoutRpcUrl } from "./client.js";
