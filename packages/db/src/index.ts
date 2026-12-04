export { db, pool, checkDatabase, closeDatabase } from "./client.js";
export * from "./repositories/external-read-state.js";
export * from "./schema/index.js";
export * as schema from "./schema/index.js";
export { authSchema } from "./schema/auth.js";
export { withTransaction, withUserLock } from "./transactions.js";
export type { Transaction } from "./transactions.js";
export { appendAuditEvent, appendAuditEventTx } from "./repositories/audit.js";
export {
  EMAIL_DELIVERY_MAX_ATTEMPTS,
  claimEmailMessageForDelivery,
  finishEmailDelivery,
  sweepEmailMessages,
} from "./repositories/email.js";
export { getNotificationInbox, markAllNotificationsRead, unreadCount, writeNotification, type NotificationInbox } from "./repositories/notifications.js";
export { replayOutboxBatch } from "./repositories/outbox.js";
export { getUserPreferences, updateLayoutPreferences } from "./repositories/preferences.js";
export {
  createTodoItem,
  deleteTodoItem,
  getTodoList,
  type TodoList,
  reorderTodoItems,
  updateTodoItem,
} from "./repositories/todos.js";
export {
  getWatchlistSymbolOrder,
  mergeWatchlistItemOrder,
  removeWatchlistSymbolFromOrder,
  saveWatchlistSymbolOrder,
} from "./repositories/watchlist-orders.js";
export { rollupUsageForDay } from "./repositories/usage.js";
export { getRunReceipt, summarizeConnectionUsage, type RunReceipt } from "./repositories/agent-activity.js";
export {
  listActiveRhjStockTokens,
  resolveRhjStockTokenByAddress,
  resolveRhjStockTokenBySymbol,
  resolveRhjStockTokenByUid,
  STOCK_TOKEN_CHAIN_ID,
} from "./repositories/stock-token-market-data.js";
export type { ActiveRhjStockToken } from "./repositories/stock-token-market-data.js";
export {
  DEX_CANDLE_INTERVALS,
  dexBucketStartFor,
  getDexChange7dForPairs,
  getDexChartFallback,
  getDexChartHistory,
  getDexPairCandidates,
  getDexPairCandidatesByTokens,
  getDexSparklinesForPairs,
  getSelectedDexPair,
  listDexMarketStates,
  markDexPairDiscoveryFailure,
  pruneDexCandles,
  upsertDexMarketStates,
  upsertDexPairCandidates,
  upsertDexPairCurrentStates,
  upsertDexPriceCandles,
  upsertSelectedDexPair,
} from "./repositories/stock-token-dex-market-data.js";
export type {
  DexCandleUpsert,
  DexChange7dResult,
  DexChartCandleRow,
  DexMarketStateRow,
  DexMarketStateStatus,
  DexMarketStateUpsertRow,
  DexPairCandidateInput,
  DexPairCandidateRow,
  DexPairCurrentStateUpsert,
} from "./repositories/stock-token-dex-market-data.js";
export { EquityResearchDbRepository, equitySecurityIdsForTokenAddresses } from "./repositories/equity-research.js";
export { TokenAnalysisDbRepository } from "./repositories/token-analysis.js";
