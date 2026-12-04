/**
 * Application-wide constants. Non-secret defaults live here; operator and
 * secret values come from /etc/robinhood-agent/app.env and providers.json.
 */

/** Valkey key namespace prefixes (§15.4). */
export const QUEUE_KEY_PREFIX = "rhaq:";
const CACHE_KEY_PREFIX = "rhac:";
export const CACHE_NAMESPACES = {
  auth: "rhac:auth:",
  rate: "rhac:rate:",
  cache: "rhac:cache:",
  oauth: "rhac:oauth:",
  session: "rhac:session:",
} as const;

/** JWE algorithm family (§10.3). */
export const JWE_ALG = "dir";
export const JWE_ENC = "A256GCM";
export const JWE_KEY_BYTES = 32;

/** Versioned risk disclosure for autonomous execution (§11.2). */
export const AUTONOMOUS_DISCLOSURE_VERSION = "agentic-risk-2026-08";
export const AUTONOMOUS_DISCLOSURE_TEXT =
  "Autonomous agentic trading can act quickly, be difficult to monitor, behave unexpectedly, and result in substantial investment losses. Deterministic limits do not eliminate trading risk.";

/** Robinhood MCP baseline endpoint (§10.1). */
export const DEFAULT_ROBINHOOD_MCP_URL = "https://agent.robinhood.com/mcp/trading";

/** Generic remote MCP hard limits. Environment values may only lower or raise
 * them inside the bounded Zod ranges declared by envSchema. */
export const MCP_LIMITS = {
  endpointUrlLength: 2_048,
  savedConnections: 10,
  enabledConnections: 5,
  discoveredTools: 100,
  discoveredToolsCeiling: 500,
  customApprovedTools: 8,
  toolsPerRun: 20,
  toolsPerRunCeiling: 100,
  initializationConcurrency: 3,
  initializationTimeoutMs: 10_000,
  toolTimeoutMs: 15_000,
  rawResponseBytes: 1_048_576,
  sanitizedResponseBytes: 262_144,
  toolInputBytes: 65_536,
  toolDefinitionBytes: 262_144,
  oauthMetadataBytes: 262_144,
  oauthRevocationResponseBytes: 65_536,
  modelToolNameLength: 64,
  curatedRedirects: 1,
} as const;

export const MCP_POLICY_REVISION = "mcp-read-policy-2026-08-27";

/**
 * A2A protocol hard limits (§21.2 of the A2A implementation spec). Environment
 * values may only lower/raise inside the bounded Zod ranges declared by
 * envSchema.
 */
export const A2A_LIMITS = {
  maxRequestBytes: 1_048_576,
  maxMessageBytes: 262_144,
  maxParts: 16,
  maxPartBytes: 16_384, // × 16 parts = 262,144 ≤ maxMessageBytes
  maxMetadataBytes: 32_768,
  maxArtifactBytes: 524_288,
  maxHistoryMessages: 64,
  maxPageSize: 50,
  taskExecutionTimeoutMs: 600_000,
  blockingRequestTimeoutMs: 55_000,
  streamIdleTimeoutMs: 300_000,
  streamKeepaliveMs: 30_000,
  workerLeaseMs: 120_000,
  workerHeartbeatMs: 30_000,
  maxActiveTasksPerPrincipal: 100,
  maxStreamsPerPrincipal: 32,
  maxPushConfigsPerTask: 3,
  pushTimeoutMs: 10_000,
  pushMaxAttempts: 10,
  pushBaseBackoffMs: 5_000,
  pushMaxBackoffMs: 300_000,
  pushChallengeTtlSeconds: 900,
  instructionChars: 4_096,
  delegationDepth: 1,
} as const;

export const A2A_POLICY_REVISION = "a2a-delegation-policy-2026-08-30";

/** Interactive agent step budget (§9.3). */
export const AGENT_MAX_STEPS = 16;

/** Bound one model step so a malformed parallel-tool burst cannot exhaust the web worker. */
export const AGENT_MAX_OUTPUT_TOKENS_PER_STEP = 4_096;

/** Cache TTL guidance (§16.3). */
export const CACHE_TTL = {
  portfolioSnapshotSeconds: 30,
  quotesSeconds: 10,
  historicalsSeconds: 60,
  fundamentalsSeconds: 300,
  earningsCalendarSeconds: 300,
  watchlistSeconds: 10,
  watchlistItemsSeconds: 30,
  positionsSeconds: 30,
  taxLotsSeconds: 30,
  tradabilitySeconds: 30,
  scansSeconds: 60,
  scannerFilterSpecsSeconds: 300,
  openOrderSeconds: 2,
  closedOrderSeconds: 30,
} as const;

/**
 * Robinhood Chain plane (§43). The onchain plane is independent of the
 * brokerage MCP; these constants describe the canonical network descriptor
 * and public fallback endpoint used only for development/emergency reads.
 */
export const ROBINHOOD_CHAIN_MAINNET_CHAIN_ID = 4663;
export const ROBINHOOD_CHAIN_PUBLIC_RPC_MAINNET = "https://rpc.mainnet.chain.robinhood.com";

/** Blockscout instance for Robinhood Chain mainnet — the free onchain data source (§20). */
export const BLOCKSCOUT_API_URL_MAINNET = "https://robinhoodchain.blockscout.com";

/**
 * Blockscout PRO API gateway (§20). PRO keys (`proapi_…`) authenticate through
 * this gateway with `Authorization: Bearer <key>`; the JSON-RPC surface is
 * scoped per chain id: `{gateway}/{chainId}/json-rpc`. Distinct from the
 * per-instance `{instance}/api/eth-rpc` endpoint used by keyless/legacy reads.
 */
export const BLOCKSCOUT_PRO_API_URL = "https://api.blockscout.com";

/** RHJ Stock Token REST API surface (§17.1). */
export const RHJ_BASE_URL = "https://api.robinhood.com/rhj";
export const RHJ_RATE_LIMIT_PER_SECOND = 60;
export const RHJ_PRICES_CACHE_SECONDS = 15;
export const RHJ_CORPORATE_ACTIONS_CACHE_SECONDS = 3_600;

// ---------------------------------------------------------------------------
// DEX Screener provider surface (§7, §9). Free public REST API — no API key.
// The chain slug for Robinhood Chain is "robinhood". `pairId` values are
// opaque provider identifiers (Uniswap v4 pool ids are 32-byte values, not
// ordinary 20-byte EVM addresses) and must never pass through
// `viem.getAddress()`.
// ---------------------------------------------------------------------------

/** DEX Screener public API base origin. */
export const DEXSCREENER_API_BASE_URL = "https://api.dexscreener.com";

/** DEX Screener web origin used for pair pages and the embedded chart. */
export const DEXSCREENER_HTTPS_ORIGIN = "https://dexscreener.com";

/** DEX Screener chain slug for Robinhood Chain (documented provider value). */
export const DEXSCREENER_ROBINHOOD_CHAIN_SLUG = "robinhood";

/** Documented provider ceiling: 300 requests/minute on the public endpoints. */
export const DEXSCREENER_MAX_REQUESTS_PER_MINUTE = 240;

/** Conservative in-process ceiling: 4 requests/second (~240/minute). */
export const DEXSCREENER_MAX_REQUESTS_PER_SECOND = 4;

/** Maximum token addresses accepted per `/tokens/v1` call (documented: 30). */
export const DEXSCREENER_TOKENS_BATCH_SIZE = 30;

/** Bounded request timeout for DEX Screener REST calls. */
export const DEXSCREENER_REQUEST_TIMEOUT_MS = 8_000;

/** Number of retries on network errors and 5xx responses. */
export const DEXSCREENER_RETRIES = 2;

/** Chain action approval TTL and session bounds (§13, §45.4). */
export const CHAIN_ACTION_APPROVAL_TTL_SECONDS = 600;
export const CHAIN_SESSION_MAX_DURATION_SECONDS = 86_400 * 30;

/** $ARCHER on Robinhood Chain — membership / holder gating (product tier, not financial advice). */
export const ARCHER_TOKEN_ADDRESS = "0x2ca41249485eb6f71981872461d0fca32058fd78" as const;
export const ARCHER_TOKEN_DECIMALS = 18;
/** Minimum whole-token units required for holder tier (1M $ARCHER with 18 decimals). */
export const ARCHER_HOLDER_MIN_BALANCE = "1000000000000000000000000" as const;
export const ARCHER_DEXSCREENER_URL =
  "https://dexscreener.com/robinhood/0xed6ed778a88e29d9e77d829c04c402429cb8046e93fc92483d9e00da8940d1d6" as const;

// ---------------------------------------------------------------------------
// Stock Token market-data worker leases.
// ---------------------------------------------------------------------------

/** DEX pair-discovery distributed lock: `rhac:locks:stock-token-dex-discovery:{chainId}`. */
export function stockTokenDexDiscoveryLockKey(chainId: number): string {
  return `${CACHE_KEY_PREFIX}locks:stock-token-dex-discovery:${chainId}`;
}

/** DEX market-sample distributed lock: `rhac:locks:stock-token-dex-sample:{chainId}`. */
export function stockTokenDexSampleLockKey(chainId: number): string {
  return `${CACHE_KEY_PREFIX}locks:stock-token-dex-sample:${chainId}`;
}

/** DEX candle-retention distributed lock: `rhac:locks:stock-token-dex-retention:{chainId}`. */
export function stockTokenDexRetentionLockKey(chainId: number): string {
  return `${CACHE_KEY_PREFIX}locks:stock-token-dex-retention:${chainId}`;
}

/**
 * Robinhood RHJ live underlying-quote pipeline (§17.1, §13-§14). RHJ
 * `/prices/{symbol}` is the raw underlying-equity bid/ask; Archer derives the
 * Stock Token-equivalent reference value by applying the registry
 * `currentMultiplier`. The worker owns these caches; the web BFF only reads
 * them.
 */

/** Per-symbol RHJ snapshot: `rhac:cache:stock-tokens:rhj-price:v1:{chainId}:{SYMBOL}`. */
export function stockTokenRhjPriceCacheKey(chainId: number, symbol: string): string {
  return `${CACHE_KEY_PREFIX}cache:stock-tokens:rhj-price:v1:${chainId}:${symbol.toUpperCase()}`;
}

/**
 * Aggregate RHJ quote universe (§42): `rhac:cache:stock-tokens:rhj-price-
 * universe:v1:{chainId}`. The worker rebuilds this after every sweep so
 * `GET /api/stocks/prices` returns the whole universe in one request instead
 * of N per-symbol reads.
 */
export function stockTokenRhjPriceUniverseCacheKey(chainId: number): string {
  return `${CACHE_KEY_PREFIX}cache:stock-tokens:rhj-price-universe:v1:${chainId}`;
}

/** Distributed RHJ sweep lock: `rhac:locks:stock-token-rhj-price-sweep:{chainId}`. */
export function stockTokenRhjPriceSweepLockKey(chainId: number): string {
  return `${CACHE_KEY_PREFIX}locks:stock-token-rhj-price-sweep:${chainId}`;
}

/**
 * RHJ snapshot cache TTL in seconds (§13). Five minutes is deliberately longer
 * than the 15-second sampling interval: Archer serves the last known quote
 * during a short RHJ or worker outage while clearly marking it stale. Never
 * expire the cache after exactly the sampling interval — that would turn a
 * transient upstream outage into complete UI data loss.
 */
export const STOCK_TOKEN_RHJ_PRICE_CACHE_TTL_SECONDS = 300;

/**
 * Aggregate universe cache TTL in seconds (§42). Same 5-minute window as the
 * per-symbol snapshots; the worker refreshes it after every sweep.
 */
export const STOCK_TOKEN_RHJ_PRICE_UNIVERSE_CACHE_TTL_SECONDS = 300;

/**
 * Freshness threshold in seconds (§23). `fresh` while the observed age is
 * <= 45s (approximately three missed 15-second samples), `stale` beyond. The
 * cache stays readable for the full five-minute TTL.
 */
export const STOCK_TOKEN_RHJ_PRICE_FRESH_THRESHOLD_SECONDS = 45;

/** Rolling RHJ pipeline metric counters (`rhac:metrics:stock-tokens:rhj-price:{name}`). */
export function stockTokenRhjPriceMetricKey(name: string): string {
  return `${CACHE_KEY_PREFIX}metrics:stock-tokens:rhj-price:${name}`;
}

// ---------------------------------------------------------------------------
// In-App Stock Token Trading Terminal (§29-§44 of the Terminal spec). The
// Terminal is a consumer of the existing Stock Token chain-action pipeline;
// these keys back the opaque firm-quote lifecycle and the distributed
// provider limiter. All quote material lives in the cache/rate-limit Valkey
// (never the BullMQ queue Valkey) and is ephemeral by design.
// ---------------------------------------------------------------------------

/** Opaque firm-quote handle cache key: `rhac:cache:terminal:quote:<id>`. */
export function stockTokenTerminalQuoteCacheKey(quoteHandle: string): string {
  return `${CACHE_KEY_PREFIX}cache:terminal:quote:${quoteHandle}`;
}

/**
 * Distributed provider limiter key: `rhac:rate:provider:<provider>:
 * <api-account-id>:<operation-class>`. Shared across web/worker/A2A so a
 * process count can never multiply a provider quota (§42).
 */
export function providerRateLimitKey(provider: string, apiAccountId: string, operationClass: string): string {
  return `${QUEUE_KEY_PREFIX}provider-rate:v2:${provider}:${apiAccountId}:${operationClass}`;
}

/** Terminal per-user firm-quote pacing window (§44). */
export const TERMINAL_QUOTE_PER_USER_WINDOW_MS = 1_000;

/** Outbox dead-letter ceiling: after this many attempts a replay is quarantined (§83). */
export const OUTBOX_DEAD_LETTER_MAX_ATTEMPTS = 8;
