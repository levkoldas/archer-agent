/**
 * Structured, typed query keys for cache coherence and invalidation.
 *
 * Deliberately NOT a client module: Server Components import these keys to
 * prefetch the exact queries the client components read, so server and client
 * always agree on the cache identity of every resource.
 */
const resourceKeys = {
  portfolio: () => ["portfolio"] as const,
  orders: (filter: string) => ["orders", { filter }] as const,
  pendingApprovals: ["approvals", "reviewable"] as const,
  approval: (id: string) => ["approvals", id] as const,
  context: ["context"] as const,
  notifications: ["notifications"] as const,
  notificationCount: ["notifications", "count"] as const,
  robinhoodConnection: ["robinhood", "connection"] as const,
  connections: ["connections"] as const,
  connectionCatalog: ["connections", "catalog"] as const,
  connection: (id: string) => ["connections", id] as const,
  connectionTools: (id: string) => ["connections", id, "tools"] as const,
  a2aTasks: ["a2a", "tasks"] as const,
  a2aTask: (id: string) => ["a2a", "tasks", id] as const,
  tradingPolicy: ["settings", "trading-policy"] as const,
  sessions: ["settings", "security", "sessions"] as const,
  passkeys: ["settings", "security", "passkeys"] as const,
  wallets: ["settings", "security", "wallets"] as const,
  automations: ["automations"] as const,
  automationRuns: (id: string) => ["automations", id, "runs"] as const,
  conversations: ["conversations"] as const,
  conversationsSearch: (q: string) => ["conversations", { q }] as const,
  conversationMessages: (id: string) => ["conversation-messages", id] as const,
  commandSearch: (q: string) => ["command-search", q] as const,
  scans: ["scans"] as const,
  watchlists: ["watchlists"] as const,
  watchlistItems: (id: string) => ["watchlists", id] as const,
  todos: ["todos"] as const,
  chainStatus: ["chain", "status"] as const,
  chainCapabilities: ["chain", "capabilities"] as const,
  chainAccounts: ["chain", "accounts"] as const,
  chainBalances: (address: string) => ["chain", "accounts", address, "balances"] as const,
  chainPositions: (address: string) => ["chain", "accounts", address, "positions"] as const,
  chainActivity: (address: string) => ["chain", "accounts", address, "activity"] as const,
  chainTokens: ["chain", "tokens"] as const,
  chainStockTokens: ["chain", "stock-tokens"] as const,
  chainStockTokenPrice: (symbol: string) => ["chain", "stock-tokens", symbol, "price"] as const,
  chainCorporateActions: ["chain", "stock-tokens", "corporate-actions"] as const,
  chainOracles: ["chain", "oracles"] as const,
  stocksOverview: ["stocks", "overview"] as const,
  brokerageChart: (symbol: string, span = "month", interval = "day", bounds = "regular") => ["charts", "brokerage_equity", symbol.toUpperCase(), { span, interval, bounds }] as const,
  stockChart: (token: string, chainId = 4663, range = "24h", interval = "1h", basis = "selected_pair") => ["charts", "stock_token_dex", chainId, token.toLowerCase(), { range, interval, basis }] as const,
  stockIdentity: (symbol: string) => ["stocks", "identity", symbol.toUpperCase()] as const,
  stockPrices: (symbol: string, tokenAddress?: string) => ["stocks", "prices", symbol.toUpperCase(), tokenAddress?.toLowerCase() ?? null] as const,
  stockPricesUniverse: ["stocks", "rhj-prices-universe"] as const,
  taxLots: (symbol: string) => ["positions", "tax-lots", symbol] as const,
  chainAllowances: (owner: string) => ["chain", "allowances", owner] as const,
  chainSessions: ["chain", "sessions"] as const,
  chainActions: ["chain", "actions"] as const,
  chainAction: (id: string) => ["chain", "actions", id] as const,
  chainPolicy: ["settings", "chain-policy"] as const,
  archerStatus: ["token", "archer", "status"] as const,
  terminalUniverse: ["terminal", "universe"] as const,
  terminalMarket: (assetUid: string) => ["terminal", "markets", assetUid] as const,
  terminalBalances: (assetUid: string) => ["terminal", "balances", assetUid] as const,
  terminalActivity: ["terminal", "activity"] as const,
  tokenLaunches: ["token-launches"] as const,
  tokenLaunch: (id: string) => ["token-launches", id] as const,
} as const;

export type QueryScope = {
  userId: string;
  connection: string;
  networkChainId: number;
  chainConfiguration: string;
  executionWallet: string;
  executionAccountId: string | null;
};
export function createQueryKeys(scope: QueryScope) {
  const prefix = ["private", scope] as const;
  type ScopedKey<V> = V extends (...args: infer A) => unknown ? (...args: A) => readonly unknown[] : readonly unknown[];
  type Scoped = { [K in keyof typeof resourceKeys]: ScopedKey<(typeof resourceKeys)[K]> };
  return Object.fromEntries(Object.entries(resourceKeys).map(([name, value]) => [name,
    typeof value === "function" ? (...args: unknown[]) => [...prefix, ...(value as (...a: unknown[]) => readonly unknown[])(...args)] : [...prefix, ...value],
  ])) as unknown as Scoped;
}
