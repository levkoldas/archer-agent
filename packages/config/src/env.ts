import { z } from "zod";
import { A2A_LIMITS, DEFAULT_ROBINHOOD_MCP_URL, MCP_LIMITS } from "./constants.js";

const booleanFromString = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");
const positiveInt = z.coerce.number().int().positive();
const decimalString = z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/, "must be a non-negative decimal string");
const optionalSecret = z.string().optional();
const url = z.url();
const optionalUrl = z.url().optional();

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    APP_NAME: z.string().min(1).default("Archer Agent"),
    APP_ORIGIN: z.url(),
    SITE_ORIGIN: z.url().optional(),
    PORT: positiveInt.max(65535).default(3000),
    HOSTNAME: z.string().min(1).default("127.0.0.1"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    RELEASE_ID: z.string().min(1).default("dev"),
    LOCAL_DEV_AUTH_BYPASS: booleanFromString,

    DATABASE_URL: z.string().min(1),
    // The web BFF fans out many concurrent reads (equity-research aggregates,
    // chain multicalls, chat setup); a pool of 8 was the bottleneck under
    // query fan-out. 16 keeps headroom without exhausting Postgres
    // connections on a single-VPS deployment.
    DATABASE_WEB_POOL_MAX: positiveInt.default(16),
    DATABASE_WORKER_POOL_MAX: positiveInt.default(16),

    VALKEY_QUEUE_URL: z.string().min(1),
    VALKEY_CACHE_URL: z.string().min(1),

    BETTER_AUTH_SECRET_CURRENT: z.string().min(32, "BETTER_AUTH_SECRET_CURRENT must be at least 32 characters"),
    BETTER_AUTH_SECRET_PREVIOUS: optionalSecret,

    // Optional read-only JSON-RPC endpoints enable ERC-1271 smart-account
    // signature verification for SIWE. Standard EOA wallets are verified
    // locally and do not need an RPC endpoint.
    SIWE_ERC1271_RPC_ETHEREUM: optionalUrl,
    SIWE_ERC1271_RPC_OPTIMISM: optionalUrl,
    SIWE_ERC1271_RPC_POLYGON: optionalUrl,
    SIWE_ERC1271_RPC_BASE: optionalUrl,
    SIWE_ERC1271_RPC_ARBITRUM: optionalUrl,
    SIWE_ERC1271_RPC_ROBINHOOD_CHAIN: optionalUrl,

    // ---------------------------------------------------------------------------
    // Robinhood Chain onchain plane (§43). The Robinhood Chain network is
    // permissionless and independent of the Robinhood brokerage MCP connection.
    // ---------------------------------------------------------------------------
    ROBINHOOD_CHAIN_RPC_URL: optionalUrl,
    ROBINHOOD_CHAIN_WS_URL: optionalUrl,
    ROBINHOOD_CHAIN_ARCHIVE_RPC_URL: optionalUrl,

    // Uniswap launch actions are a native Robinhood Chain capability. Runtime
    // settings below tune validation and evidence freshness; they do not gate
    // access to the feature or to any compatible strategy.
    TOKEN_LAUNCH_PLAN_TTL_SECONDS: positiveInt.max(3_600).default(600),
    TOKEN_LAUNCH_SIMULATION_MAX_AGE_SECONDS: positiveInt.max(600).default(120),
    TOKEN_LAUNCH_SIMULATION_MAX_BLOCKS: positiveInt.max(200).default(20),
    TOKEN_LAUNCH_ATTESTATION_CACHE_SECONDS: positiveInt.max(3_600).default(60),
    TOKEN_LAUNCH_GAS_BALANCE_RESERVE_WEI: z
      .string()
      .regex(/^(?:0|[1-9]\d{0,77})$/, "must be a non-negative integer amount of wei")
      .default("1000000000000000"),
    TOKEN_LAUNCH_TERMS_VERSION: z.string().min(1).max(40).default("2026-09-03-fees-v1"),
    TOKEN_MEDIA_MODE: z.enum(["disabled", "kubo"]).default("disabled"),
    KUBO_API_URL: optionalUrl,
    KUBO_API_BEARER_TOKEN: z.string().min(1).optional(),
    TOKEN_MEDIA_PUBLIC_GATEWAY: optionalUrl,
    TOKEN_MEDIA_MAX_BYTES: positiveInt.max(10 * 1024 * 1024).default(2 * 1024 * 1024),
    TOKEN_MEDIA_MAX_DIMENSION: positiveInt.max(16_384).default(4_096),
    TOKEN_MEDIA_MAX_ITEMS_PER_WORKSPACE: positiveInt.max(10_000).default(100),
    TOKEN_MEDIA_MAX_UPLOADS_PER_HOUR: positiveInt.max(1_000).default(10),
    TOKEN_MEDIA_APPROVED_HTTPS_PREFIXES: z.string().default(""),

    ETHEREUM_RPC_URL: optionalUrl,
    ETHEREUM_WS_URL: optionalUrl,
    // Only required for a self-hosted Nitro node — not for ordinary
    // application interaction with Robinhood Chain.
    ETHEREUM_BEACON_URL: optionalUrl,

    // Reown AppKit project id (public; never a secret). When absent, wallet
    // connectivity intentionally falls back to injected browser wallets only.
    NEXT_PUBLIC_REOWN_PROJECT_ID: z.string().optional(),
    // Optional public, credential-free override for wallet network onboarding.
    // When omitted, the browser uses the deployment's /api/chain/rpc gateway.
    NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL: optionalUrl,

    // Alchemy smart-account / gas sponsorship infrastructure.
    ALCHEMY_API_KEY: optionalSecret,
    ALCHEMY_GAS_POLICY_ID: optionalSecret,

    // Swap provider API keys and endpoints. The terminal supports only the
    // Uniswap provider family; no other swap provider is configured.
    UNISWAP_API_KEY: optionalSecret,
    UNISWAP_API_URL: url.default("https://trade-api.gateway.uniswap.org/v1"),
    // Bounded deadline for external swap/bridge provider HTTP calls; a stuck
    // provider must fail the quote, never hang it.
    SWAP_PROVIDER_TIMEOUT_MS: positiveInt.max(60_000).default(10_000),

    // ---------------------------------------------------------------------------
    // In-App Stock Token Trading Terminal (§1-§139 of the Terminal spec). The
    // Terminal is a first-party authenticated workspace at /terminal that
    // consumes the existing Stock Token chain-action pipeline; it is not a
    // second execution engine. There are deliberately no enable/disable
    // feature gates: the Terminal is always on, and the only configured
    // execution provider is Uniswap (Trading API, UniswapX intent route and
    // direct v2/v3/v4 AMM quotes). The authoritative compliance gate remains
    // the persisted stock_token_acquisition eligibility check in the
    // chain-action preparation pipeline (§5, §8). Only operational tuning
    // knobs remain below.
    // ---------------------------------------------------------------------------

    // Firm quote lifecycle (§34, §39): application maximum quote age and the
    // maximum age of the RHJ safety snapshot reused at preparation.
    STOCK_TOKEN_TERMINAL_MAX_QUOTE_AGE_SECONDS: positiveInt.max(300).default(30),
    STOCK_TOKEN_TERMINAL_MAX_RHJ_SAFETY_AGE_SECONDS: positiveInt.max(300).default(30),
    // Browser market-data poll cadence while the Terminal is visible (§67).
    STOCK_TOKEN_TERMINAL_MARKET_POLL_SECONDS: positiveInt.max(60).default(5),
    // 1m candle retention (§61).
    STOCK_TOKEN_TERMINAL_1M_RETENTION_DAYS: positiveInt.max(3_650).default(14),

    // Provider-global terminal budget (requests per second). This is Archer's
    // internal safety budget — generally LOWER than the account's
    // contractual/provider maximum (§43). When unset, the provider uses its
    // existing default pacing.
    UNISWAP_TERMINAL_RPS_BUDGET: z.coerce.number().positive().optional(),

    // Worker-role isolation (§85): the same worker binary can run one of
    // `critical` (chain/trade reconciliation), `market` (RHJ/DEX/registry),
    // `research` (SEC/equity research) or `all` (single-process development).
    WORKER_ROLE: z.enum(["critical", "market", "research", "analysis", "all"]).default("all"),
    TOKEN_ANALYSIS_CONCURRENCY: positiveInt.max(8).default(2),
    TOKEN_ANALYSIS_INDEX_CONCURRENCY: positiveInt.max(4).default(1),
    TOKEN_ANALYSIS_DEADLINE_MS: positiveInt.min(10000).max(120000).default(60000),
    TOKEN_ANALYSIS_MAX_HISTORY_DAYS: positiveInt.max(365).default(365),
    TOKEN_ANALYSIS_REQUESTS_PER_MINUTE: positiveInt.max(100).default(10),
    TOKEN_ANALYSIS_REQUESTS_PER_DAY: positiveInt.max(10000).default(200),
    TOKEN_ANALYSIS_REFRESH_COOLDOWN_SECONDS: positiveInt.min(30).max(3600).default(30),
    TOKEN_ANALYSIS_OBJECT_STORE_DIRECTORY: z.string().min(1).default("var/token-analysis"),
    TOKEN_ANALYSIS_SOURCE_REGISTRY_PATH: z.string().min(1).default("config/token-analysis-sources.json"),
    TOKEN_ANALYSIS_EVIDENCE_RETENTION_DAYS: positiveInt.max(365).default(90),
    TOKEN_ANALYSIS_REPORT_RETENTION_DAYS: positiveInt.max(3650).default(365),
    TOKEN_ANALYSIS_INDEX_IDLE_DAYS: positiveInt.max(90).default(7),
    DATABASE_ANALYSIS_WORKER_POOL_MAX: positiveInt.max(32).default(8),
    GOPLUS_API_TOKEN: optionalSecret,
    GOPLUS_MAX_RPS: positiveInt.max(60).default(1),
    COINGECKO_PRO_API_KEY: optionalSecret,
    COINGECKO_MAX_RPS: positiveInt.max(60).default(1),
    GITHUB_PUBLIC_READ_TOKEN: optionalSecret,
    // Explicit pool budgets per worker role so the total application
    // connection count stays inside a documented host budget (§87).
    DATABASE_CRITICAL_WORKER_POOL_MAX: positiveInt.default(8),
    DATABASE_MARKET_WORKER_POOL_MAX: positiveInt.default(8),
    DATABASE_RESEARCH_WORKER_POOL_MAX: positiveInt.default(8),

    // Current cross-chain provider APIs. Across production Swap API requires
    // both a Bearer API key and a 2-byte integrator id; LI.FI remains usable
    // without a key but accepts one for production quota/attribution.
    ACROSS_API_KEY: optionalSecret,
    ACROSS_INTEGRATOR_ID: z
      .string()
      .regex(/^0x[0-9a-fA-F]{4}$/)
      .optional(),
    ACROSS_API_URL: url.default("https://app.across.to/api"),
    LIFI_API_KEY: optionalSecret,
    LIFI_API_URL: url.default("https://li.quest/v1"),
    RELAY_API_URL: url.default("https://api.relay.link"),

    // ---------------------------------------------------------------------------
    // Blockscout onchain reads (§39). Blockscout remains the free onchain data
    // source for contract metadata, balances, transfers, transactions,
    // approvals and explorer functionality — it is NOT a Stock Token
    // market-price source. The worker and BFF read onchain state through the
    // instance's ETH-compatible JSON-RPC endpoint (`{url}/api/eth-rpc`)
    // instead of the paid Chainlink Data Streams API.
    //
    // A current Blockscout PRO key (prefix `proapi_`) is authenticated against
    // the PRO gateway (`BLOCKSCOUT_PRO_API_URL`) with an `Authorization: Bearer`
    // header, at the chain-scoped JSON-RPC route `{gateway}/{chainId}/json-rpc`.
    // PRO keys are NOT interchangeable with the legacy per-instance `?apikey=`
    // contract, and only a PRO key unlocks keyed throughput.
    // ---------------------------------------------------------------------------
    BLOCKSCOUT_API_URL: url.default("https://robinhoodchain.blockscout.com"),
    BLOCKSCOUT_API_KEY: optionalSecret,
    // PRO API gateway used when BLOCKSCOUT_API_KEY is a `proapi_` key. The
    // JSON-RPC route is `{BLOCKSCOUT_PRO_API_URL}/{chainId}/json-rpc` with
    // `Authorization: Bearer <key>`.
    BLOCKSCOUT_PRO_API_URL: url.default("https://api.blockscout.com"),
    // In-process pacing ceiling for Blockscout reads (requests per second).
    // Only PRO-keyed deployments unlock keyed throughput; keyless and
    // legacy-key deployments are clamped to the public per-IP limit
    // (~3 req/min) regardless of this value.
    BLOCKSCOUT_MAX_RPS: positiveInt.default(4),

    // ---------------------------------------------------------------------------
    // Stock Token reference-price pipeline (§6). Robinhood RHJ is the
    // authoritative reference source; DEX Screener supplies selected-pair DEX
    // market data. All values are server-only — never NEXT_PUBLIC_*. The
    // worker is the only process that talks to RHJ or DEX Screener; the web
    // BFF reads Valkey/PostgreSQL only. There is no Chainlink path in Stock
    // Token pricing and no feed-directory dependency.
    // ---------------------------------------------------------------------------
    // RHJ upstream caches /prices responses for ~15 seconds, so sample on the
    // same cadence. Minimum 15 seconds; any smaller value would waste the
    // upstream cache window.
    STOCK_TOKEN_RHJ_PRICE_SAMPLE_SECONDS: positiveInt.default(15),
    // DEX market sweep cadence (seconds). The batched `/tokens/v1` endpoint
    // turns the whole Stock Token universe into a handful of requests.
    STOCK_TOKEN_DEX_SAMPLE_SECONDS: positiveInt.default(60),
    // Full pair-discovery sweep cadence (seconds). One `/token-pairs/v1`
    // request per Stock Token, paced under the provider safety ceiling.
    STOCK_TOKEN_DEX_DISCOVERY_SECONDS: positiveInt.default(3_600),
    // Internal DEX Screener request ceiling (requests per minute). The
    // documented public limit is 300/min; the default leaves ~20% headroom.
    STOCK_TOKEN_DEX_MAX_RPM: positiveInt.default(240),
    // Bounded timeout for individual DEX Screener REST requests.
    STOCK_TOKEN_DEX_REQUEST_TIMEOUT_MS: positiveInt.default(8_000),
    // Pair-switch hysteresis: a challenger pool must reach at least
    // current × this ratio before the selected pool is replaced.
    STOCK_TOKEN_DEX_PAIR_SWITCH_RATIO: z.coerce.number().positive().default(1.5),
    // Local sampled-candle retention windows.
    STOCK_TOKEN_DEX_5M_RETENTION_DAYS: positiveInt.default(14),
    STOCK_TOKEN_DEX_1H_RETENTION_DAYS: positiveInt.default(400),

    // Equity Research is a native, local-read-first capability. Workers own
    // SEC, OpenFIGI, and ECB access; the UI/BFF and agent read PostgreSQL and
    // the existing market caches.
    EQUITY_RESEARCH_ADMIN_USER_IDS: z.string().default(""),
    EQUITY_RESEARCH_BRIEF_RATE_LIMIT_PER_DAY: positiveInt.max(1_000).default(10),

    SEC_EDGAR_USER_AGENT: z.string().min(10).default("Archer Agent Equity Research <research@example.invalid>"),
    SEC_EDGAR_MAX_RPS: z.coerce.number().positive().max(9).default(2),
    SEC_EDGAR_BURST: positiveInt.max(20).default(4),
    SEC_EDGAR_TIMEOUT_MS: positiveInt.min(1_000).max(120_000).default(15_000),
    SEC_EDGAR_MAX_RESPONSE_BYTES: positiveInt.min(100_000).max(100_000_000).default(25_000_000),
    SEC_EDGAR_BACKFILL_YEARS: positiveInt.max(20).default(5),
    SEC_EDGAR_HOT_SYNC_MINUTES: positiveInt.max(24 * 60).default(60),
    SEC_EDGAR_WARM_SYNC_HOURS: positiveInt.max(7 * 24).default(6),
    SEC_EDGAR_COLD_SYNC_HOURS: positiveInt.max(30 * 24).default(24),

    OPENFIGI_API_KEY: optionalSecret,
    OPENFIGI_BATCH_SIZE: positiveInt.max(100).default(5),
    OPENFIGI_MAX_REQUESTS_PER_WINDOW: positiveInt.max(1_000).default(25),
    OPENFIGI_WINDOW_SECONDS: positiveInt.max(3_600).default(60),

    ECB_FX_BASE_URL: url.default("https://data-api.ecb.europa.eu/service"),
    EQUITY_RESEARCH_DOCUMENT_STORAGE: z.enum(["database", "object_store"]).default("database"),
    EQUITY_RESEARCH_OBJECT_STORE_DIRECTORY: z.string().trim().min(1).default("local/equity-research-documents"),
    EQUITY_RESEARCH_DOCUMENT_RETENTION_DAYS: positiveInt.max(3_650).default(180),
    EQUITY_RESEARCH_MAX_DOCUMENT_BYTES: positiveInt.min(100_000).max(50_000_000).default(15_000_000),
    EQUITY_RESEARCH_MAX_COMPARE_SECURITIES: positiveInt.min(2).max(4).default(4),
    EQUITY_RESEARCH_MAX_SCREEN_RESULTS: positiveInt.max(100).default(100),

    // Private read-only Provider API used by the separately deployed public
    // protocol gateway. This application holds public verification keys only.
    ARCHER_PROVIDER_ISSUER: z.string().min(1).default("archer-protocol-gateway"),
    ARCHER_PROVIDER_AUDIENCE: z.string().min(1).default("archer-provider-v1"),
    ARCHER_PROVIDER_PUBLIC_KEYS_JSON: z.string().default("{}"),
    ARCHER_PROVIDER_MAX_TOKEN_LIFETIME_SECONDS: positiveInt.max(60).default(60),
    ARCHER_PROVIDER_RATE_LIMIT_PER_MINUTE: positiveInt.max(10_000).default(600),

    CHAIN_POLICY_VERSION: positiveInt.default(1),
    CHAIN_DEFAULT_MAX_SLIPPAGE_BPS: positiveInt.default(100),
    // Unit-qualified economic bounds (ETH / USD) — no ambiguous unitless names.
    CHAIN_DEFAULT_MAX_GAS_ETH: decimalString.optional(),
    CHAIN_HARD_MAX_GAS_ETH: decimalString.optional(),
    CHAIN_HIGH_VALUE_FINALITY_THRESHOLD_USD: decimalString.optional(),

    LIGHTER_NETWORK: z.string().min(1).default("robinhood"),
    LIGHTER_API_URL: optionalUrl,
    LIGHTER_WS_URL: optionalUrl,

    // Arcus reads use its configured endpoint; signing/execution is unsupported.
    ARCUS_API_URL: optionalUrl,
    ARCUS_WS_URL: optionalUrl,

    TOKEN_JWE_ACTIVE_KID: z.string().min(1),

    ROBINHOOD_MCP_URL: z.url().default(DEFAULT_ROBINHOOD_MCP_URL),
    ROBINHOOD_OAUTH_CALLBACK_URL: z.url().optional(),
    ROBINHOOD_OAUTH_FLOW_TTL_SECONDS: positiveInt.default(900),
    MCP_OAUTH_CALLBACK_URL: optionalUrl,
    MCP_OAUTH_FLOW_TTL_SECONDS: positiveInt.max(3_600).default(900),
    MCP_MAX_SAVED_CONNECTIONS: positiveInt.max(50).default(MCP_LIMITS.savedConnections),
    MCP_MAX_ENABLED_CONNECTIONS: positiveInt.max(20).default(MCP_LIMITS.enabledConnections),
    MCP_MAX_DISCOVERED_TOOLS: positiveInt.max(MCP_LIMITS.discoveredToolsCeiling).default(MCP_LIMITS.discoveredTools),
    MCP_MAX_CUSTOM_APPROVED_TOOLS: positiveInt.max(50).default(MCP_LIMITS.customApprovedTools),
    MCP_MAX_TOOLS_PER_RUN: positiveInt.max(MCP_LIMITS.toolsPerRunCeiling).default(MCP_LIMITS.toolsPerRun),
    MCP_INITIALIZATION_CONCURRENCY: positiveInt.max(10).default(MCP_LIMITS.initializationConcurrency),
    MCP_INITIALIZATION_TIMEOUT_MS: positiveInt.max(60_000).default(MCP_LIMITS.initializationTimeoutMs),
    MCP_TOOL_TIMEOUT_MS: positiveInt.max(120_000).default(MCP_LIMITS.toolTimeoutMs),
    MCP_RAW_RESPONSE_MAX_BYTES: positiveInt.min(4_096).max(5_242_880).default(MCP_LIMITS.rawResponseBytes),
    MCP_SANITIZED_RESPONSE_MAX_BYTES: positiveInt.min(1_024).max(1_048_576).default(MCP_LIMITS.sanitizedResponseBytes),
    MCP_EGRESS_PROXY_URL: optionalUrl,
    MCP_EGRESS_MODE: z.enum(["direct_pinned", "verified_proxy"]).default("direct_pinned"),
    MCP_EGRESS_PROXY_POLICY_VERSION: z.string().min(1).optional(),
    MCP_DISCOVERY_CACHE_TTL_SECONDS: positiveInt.max(86_400).default(900),
    MCP_HEALTH_SWEEP_SECONDS: positiveInt.max(86_400).default(3_600),
    MCP_MAX_CONCURRENT_CALLS_PER_CONNECTION: positiveInt.max(32).default(4),
    MCP_CIRCUIT_FAILURE_THRESHOLD: positiveInt.max(100).default(5),
    MCP_CIRCUIT_OPEN_SECONDS: positiveInt.max(3_600).default(60),
    MCP_CIRCUIT_HALF_OPEN_PROBES: positiveInt.max(20).default(1),
    MCP_MAX_RETRIES_IDEMPOTENT_READS: positiveInt.max(5).default(2),
    MCP_MAX_RESULT_BYTES: positiveInt.min(1_024).max(5_242_880).default(MCP_LIMITS.sanitizedResponseBytes),
    MCP_RATE_LIMIT_PER_MINUTE: positiveInt.max(10_000).default(600),

    // ---------------------------------------------------------------------------
    // A2A protocol gateway (§21 of the A2A implementation spec). The A2A
    // server, outbound delegation, streaming, push, and gRPC bindings are
    // native to the deployment — they are always compiled in, always served,
    // and always advertised on the Agent Card. The values below are operational
    // parameters (ports, deadlines, retention, secrets), never capability
    // switches.
    // ---------------------------------------------------------------------------
    A2A_PROTOCOL_VERSION: z.literal("1.0").default("1.0"),
    A2A_PUBLIC_ORIGIN: optionalUrl,
    A2A_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
    A2A_HTTP_PORT: positiveInt.max(65535).default(3001),
    A2A_GRPC_HOST: z.string().min(1).default("127.0.0.1"),
    A2A_GRPC_PORT: positiveInt.max(65535).default(3002),
    A2A_GRPC_PUBLIC_URL: optionalUrl,
    // v1.0 is the single wire era: A2A_PROTOCOL_VERSION is fixed at "1.0" and
    // the gateway rejects any other version. Legacy v0.3 is not implemented,
    // so there is deliberately no A2A_LEGACY_V03_ENABLED knob to set.
    A2A_MAX_REQUEST_BYTES: positiveInt.max(5_242_880).default(A2A_LIMITS.maxRequestBytes),
    A2A_MAX_MESSAGE_BYTES: positiveInt.max(1_048_576).default(A2A_LIMITS.maxMessageBytes),
    A2A_MAX_PARTS: positiveInt.max(64).default(A2A_LIMITS.maxParts),
    A2A_MAX_PART_BYTES: positiveInt.max(524_288).default(A2A_LIMITS.maxPartBytes),
    A2A_MAX_METADATA_BYTES: positiveInt.max(65_536).default(A2A_LIMITS.maxMetadataBytes),
    A2A_MAX_ARTIFACT_BYTES: positiveInt.max(1_048_576).default(A2A_LIMITS.maxArtifactBytes),
    A2A_MAX_HISTORY_MESSAGES: positiveInt.max(256).default(A2A_LIMITS.maxHistoryMessages),
    A2A_MAX_PAGE_SIZE: positiveInt.max(100).default(A2A_LIMITS.maxPageSize),
    A2A_TASK_EXECUTION_TIMEOUT_MS: positiveInt.max(3_600_000).default(A2A_LIMITS.taskExecutionTimeoutMs),
    A2A_BLOCKING_REQUEST_TIMEOUT_MS: positiveInt.max(600_000).default(A2A_LIMITS.blockingRequestTimeoutMs),
    A2A_STREAM_IDLE_TIMEOUT_MS: positiveInt.max(600_000).default(A2A_LIMITS.streamIdleTimeoutMs),
    A2A_STREAM_KEEPALIVE_MS: positiveInt.max(300_000).default(A2A_LIMITS.streamKeepaliveMs),
    A2A_WORKER_LEASE_MS: positiveInt.max(600_000).default(A2A_LIMITS.workerLeaseMs),
    A2A_WORKER_HEARTBEAT_MS: positiveInt.max(300_000).default(A2A_LIMITS.workerHeartbeatMs),
    A2A_MAX_ACTIVE_TASKS_PER_PRINCIPAL: positiveInt.max(1_000).default(A2A_LIMITS.maxActiveTasksPerPrincipal),
    A2A_MAX_STREAMS_PER_PRINCIPAL: positiveInt.max(200).default(A2A_LIMITS.maxStreamsPerPrincipal),
    A2A_MAX_PUSH_CONFIGS_PER_TASK: positiveInt.max(10).default(A2A_LIMITS.maxPushConfigsPerTask),

    A2A_PUSH_TIMEOUT_MS: positiveInt.max(120_000).default(A2A_LIMITS.pushTimeoutMs),
    A2A_PUSH_MAX_ATTEMPTS: positiveInt.max(20).default(A2A_LIMITS.pushMaxAttempts),
    A2A_PUSH_BASE_BACKOFF_MS: positiveInt.max(600_000).default(A2A_LIMITS.pushBaseBackoffMs),
    A2A_PUSH_MAX_BACKOFF_MS: positiveInt.max(3_600_000).default(A2A_LIMITS.pushMaxBackoffMs),
    A2A_PUSH_CHALLENGE_TTL_SECONDS: positiveInt.max(3_600).default(A2A_LIMITS.pushChallengeTtlSeconds),
    A2A_CARD_CACHE_TTL_SECONDS: positiveInt.max(86_400).default(300),
    A2A_CARD_REVALIDATE_SECONDS: positiveInt.max(604_800).default(86_400),
    A2A_ALLOW_UNSIGNED_CUSTOM_AGENTS: booleanFromString,
    A2A_TRUSTED_JKU_ORIGINS: z.string().default(""),
    A2A_AGENT_CARD_SIGNING_ACTIVE_KID: z
      .string()
      .min(1)
      .max(1_024)
      .regex(/^[A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*$/, "must contain comma-separated environment-safe key ids")
      .optional(),
    A2A_AGENT_CARD_JWKS_PATH: z.string().min(1).default("/.well-known/jwks.json"),
    A2A_SERVICE_TOKEN_ISSUER: z.string().min(1).default("archer-a2a"),
    A2A_SERVICE_TOKEN_AUDIENCE: z.string().min(1).default("archer-a2a-v1"),
    A2A_JWT_ISSUERS_FILE: z.string().optional(),
    A2A_TASK_RETENTION_DAYS: positiveInt.max(3_650).default(30),
    A2A_EVENT_RETENTION_DAYS: positiveInt.max(3_650).default(30),
    A2A_CARD_HISTORY_RETENTION_DAYS: positiveInt.max(3_650).default(90),
    A2A_DIAGNOSTIC_RETENTION_DAYS: positiveInt.max(3_650).default(30),
    A2A_STAGED_AUTH_TTL_MINUTES: positiveInt.max(60).default(15),
    TRADE_APPROVAL_TTL_SECONDS: positiveInt.default(300),
    DEFAULT_MAX_ORDER_NOTIONAL_USD: decimalString,
    DEFAULT_MAX_DAILY_NOTIONAL_USD: decimalString,

    /** The single configured LLM provider:model used for every task (§8). */
    LLM_MODEL: z.string().min(1),

    PROVIDER_FILE: z.string().min(1).default("/etc/robinhood-agent/providers.json"),

    SMTP_HOST: z.string().min(1),
    SMTP_PORT: positiveInt.max(65535).default(587),
    SMTP_SECURE: booleanFromString,
    SMTP_USER: optionalSecret,
    SMTP_PASSWORD: optionalSecret,
    SMTP_FROM: z.string().min(1),

    ACME_EMAIL: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMTP_USER"],
        message: "SMTP_USER and SMTP_PASSWORD must be configured together",
      });
    }

    // A gas policy is meaningless without the Alchemy key that authorizes it.
    if (env.ALCHEMY_GAS_POLICY_ID && !env.ALCHEMY_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ALCHEMY_GAS_POLICY_ID"],
        message: "ALCHEMY_GAS_POLICY_ID requires ALCHEMY_API_KEY",
      });
    }

    if (Boolean(env.ACROSS_API_KEY) !== Boolean(env.ACROSS_INTEGRATOR_ID)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ACROSS_API_KEY"],
        message: "ACROSS_API_KEY and ACROSS_INTEGRATOR_ID must be configured together",
      });
    }

    // Scheme discipline: an HTTP URL must never be used for WebSockets and a
    // WS URL must never be used for HTTP JSON-RPC.
    if (env.ROBINHOOD_CHAIN_WS_URL && /^http:\/\//.test(env.ROBINHOOD_CHAIN_WS_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ROBINHOOD_CHAIN_WS_URL"],
        message: "ROBINHOOD_CHAIN_WS_URL must be a ws:// or wss:// URL, not http://",
      });
    }
    if (env.ROBINHOOD_CHAIN_RPC_URL && /^wss?:\/\//.test(env.ROBINHOOD_CHAIN_RPC_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ROBINHOOD_CHAIN_RPC_URL"],
        message: "ROBINHOOD_CHAIN_RPC_URL must be an http(s):// JSON-RPC URL, not a WebSocket URL",
      });
    }
    if (env.NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL) {
      const clientRpc = new URL(env.NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL);
      const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(clientRpc.hostname);
      if (clientRpc.protocol !== "https:" && !loopback) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL"],
          message: "NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL must use HTTPS outside local development",
        });
      }
    }
    if (env.TOKEN_MEDIA_MODE === "kubo") {
      if (!env.KUBO_API_URL || !env.TOKEN_MEDIA_PUBLIC_GATEWAY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["TOKEN_MEDIA_MODE"],
          message: "TOKEN_MEDIA_MODE=kubo requires KUBO_API_URL and TOKEN_MEDIA_PUBLIC_GATEWAY",
        });
      }
      if (env.KUBO_API_URL) {
        const kubo = new URL(env.KUBO_API_URL);
        const privateHost =
          kubo.hostname === "localhost" ||
          kubo.hostname === "127.0.0.1" ||
          kubo.hostname === "::1" ||
          kubo.hostname === "[::1]" ||
          /^[a-z0-9-]+$/i.test(kubo.hostname) ||
          /^10\./.test(kubo.hostname) ||
          /^192\.168\./.test(kubo.hostname) ||
          /^172\.(?:1[6-9]|2\d|3[01])\./.test(kubo.hostname);
        if (!privateHost || !["http:", "https:"].includes(kubo.protocol) || kubo.username || kubo.password) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["KUBO_API_URL"],
            message: "KUBO_API_URL must resolve through a loopback or private-network hostname",
          });
        }
      }
      if (env.TOKEN_MEDIA_PUBLIC_GATEWAY) {
        const gateway = new URL(env.TOKEN_MEDIA_PUBLIC_GATEWAY);
        if (gateway.protocol !== "https:" || gateway.username || gateway.password || gateway.search || gateway.hash) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["TOKEN_MEDIA_PUBLIC_GATEWAY"],
            message:
              "TOKEN_MEDIA_PUBLIC_GATEWAY must be an HTTPS URL without credentials, query parameters, or a fragment",
          });
        }
      }
    }
    for (const prefixValue of env.TOKEN_MEDIA_APPROVED_HTTPS_PREFIXES.split(",")
      .map((value) => value.trim())
      .filter(Boolean)) {
      try {
        const prefix = new URL(prefixValue);
        if (
          prefix.protocol !== "https:" ||
          prefix.username ||
          prefix.password ||
          prefix.hash ||
          prefix.search ||
          !prefix.pathname.endsWith("/")
        ) {
          throw new Error("invalid prefix");
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["TOKEN_MEDIA_APPROVED_HTTPS_PREFIXES"],
          message: "Every approved token-media prefix must be a canonical HTTPS URL ending in /",
        });
      }
    }
    if (env.ETHEREUM_WS_URL && /^http:\/\//.test(env.ETHEREUM_WS_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ETHEREUM_WS_URL"],
        message: "ETHEREUM_WS_URL must be a ws:// or wss:// URL, not http://",
      });
    }

    if (env.LOCAL_DEV_AUTH_BYPASS && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["LOCAL_DEV_AUTH_BYPASS"],
        message: "LOCAL_DEV_AUTH_BYPASS cannot be enabled in production",
      });
    }

    if (env.MCP_SANITIZED_RESPONSE_MAX_BYTES > env.MCP_RAW_RESPONSE_MAX_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_SANITIZED_RESPONSE_MAX_BYTES"],
        message: "MCP_SANITIZED_RESPONSE_MAX_BYTES cannot exceed MCP_RAW_RESPONSE_MAX_BYTES",
      });
    }
    if (env.MCP_MAX_ENABLED_CONNECTIONS > env.MCP_MAX_SAVED_CONNECTIONS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_MAX_ENABLED_CONNECTIONS"],
        message: "MCP_MAX_ENABLED_CONNECTIONS cannot exceed MCP_MAX_SAVED_CONNECTIONS",
      });
    }
    if (env.MCP_MAX_CUSTOM_APPROVED_TOOLS > env.MCP_MAX_DISCOVERED_TOOLS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_MAX_CUSTOM_APPROVED_TOOLS"],
        message: "MCP_MAX_CUSTOM_APPROVED_TOOLS cannot exceed MCP_MAX_DISCOVERED_TOOLS",
      });
    }
    if (env.MCP_EGRESS_PROXY_URL) {
      const proxy = new URL(env.MCP_EGRESS_PROXY_URL);
      if (!["http:", "https:"].includes(proxy.protocol) || proxy.search || proxy.hash) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MCP_EGRESS_PROXY_URL"],
          message: "MCP_EGRESS_PROXY_URL must be an HTTP(S) proxy URL without a query or fragment",
        });
      }
    }
    // Proxy egress mode requires a verified enforcement contract (§5.4): a
    // proxy URL alone no longer bypasses the local DNS pinning guarantee.
    if (env.MCP_EGRESS_MODE === "verified_proxy") {
      if (!env.MCP_EGRESS_PROXY_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MCP_EGRESS_MODE"],
          message: "verified_proxy egress requires MCP_EGRESS_PROXY_URL",
        });
      }
      if (!env.MCP_EGRESS_PROXY_POLICY_VERSION) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MCP_EGRESS_PROXY_POLICY_VERSION"],
          message:
            "verified_proxy egress requires MCP_EGRESS_PROXY_POLICY_VERSION with a source-controlled policy assertion",
        });
      }
    } else if (env.MCP_EGRESS_PROXY_URL && env.MCP_EGRESS_PROXY_POLICY_VERSION) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_EGRESS_MODE"],
        message: "MCP_EGRESS_MODE must be verified_proxy when a proxy policy version is configured",
      });
    }

    // A2A cross-field rules (§21.2).
    if (env.A2A_MAX_PART_BYTES * env.A2A_MAX_PARTS > env.A2A_MAX_MESSAGE_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["A2A_MAX_PART_BYTES"],
        message: "A2A_MAX_PART_BYTES × A2A_MAX_PARTS must not exceed A2A_MAX_MESSAGE_BYTES",
      });
    }
    if (env.A2A_WORKER_HEARTBEAT_MS >= env.A2A_WORKER_LEASE_MS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["A2A_WORKER_HEARTBEAT_MS"],
        message: "A2A_WORKER_HEARTBEAT_MS must be comfortably less than A2A_WORKER_LEASE_MS",
      });
    }
    if (env.A2A_STREAM_KEEPALIVE_MS >= env.A2A_STREAM_IDLE_TIMEOUT_MS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["A2A_STREAM_KEEPALIVE_MS"],
        message: "A2A_STREAM_KEEPALIVE_MS must be below A2A_STREAM_IDLE_TIMEOUT_MS",
      });
    }
    if (env.A2A_MAX_PAGE_SIZE > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["A2A_MAX_PAGE_SIZE"],
        message: "A2A_MAX_PAGE_SIZE cannot exceed the protocol/global cap of 100",
      });
    }
    if ([env.A2A_HTTP_PORT, env.A2A_GRPC_PORT].some((port) => port === env.PORT || port === 6379 || port === 5432)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["A2A_HTTP_PORT"],
        message: "A2A gateway ports must not conflict with web, Valkey (6379), or PostgreSQL (5432)",
      });
    }

    // DEX Screener operational bounds (§9): the internal request ceiling must
    // stay below the documented 300 requests/minute provider limit, and the
    // pair-switch hysteresis ratio must be economically meaningful (>= 1.01).
    if (env.STOCK_TOKEN_DEX_MAX_RPM > 290) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["STOCK_TOKEN_DEX_MAX_RPM"],
        message: "STOCK_TOKEN_DEX_MAX_RPM must stay below the documented 300 requests/minute provider limit",
      });
    }
    if (env.STOCK_TOKEN_DEX_PAIR_SWITCH_RATIO < 1.01) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["STOCK_TOKEN_DEX_PAIR_SWITCH_RATIO"],
        message: "STOCK_TOKEN_DEX_PAIR_SWITCH_RATIO must be at least 1.01 to avoid pool thrashing",
      });
    }

    // RHJ /prices responses are cached upstream for 15 seconds; sampling any
    // faster would repeatedly re-fetch the same cached value.
    if (env.STOCK_TOKEN_RHJ_PRICE_SAMPLE_SECONDS < 15) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["STOCK_TOKEN_RHJ_PRICE_SAMPLE_SECONDS"],
        message: "STOCK_TOKEN_RHJ_PRICE_SAMPLE_SECONDS must be at least 15 seconds",
      });
    }

    const secUserAgentHasContact = /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|https:\/\/)/i.test(
      env.SEC_EDGAR_USER_AGENT,
    );
    if (!secUserAgentHasContact) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SEC_EDGAR_USER_AGENT"],
        message:
          "SEC_EDGAR_USER_AGENT must identify the application and contain a monitored email address or HTTPS contact URL",
      });
    }
    if (!env.OPENFIGI_API_KEY && env.OPENFIGI_BATCH_SIZE > 5) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["OPENFIGI_BATCH_SIZE"],
        message: "Keyless OpenFIGI v3 batches must not exceed 5 mapping jobs",
      });
    }
  });

function deriveSiteOrigin(appOrigin: string): string {
  const app = new URL(appOrigin);
  if (!app.hostname.startsWith("app.")) return app.origin;
  const site = new URL(app.origin);
  site.hostname = app.hostname.slice("app.".length);
  return site.origin;
}

function deriveA2aGrpcUrl(appOrigin: string): string {
  // Native gRPC interface default: https://a2a.<domain> (or the app domain
  // when it is not an app.* host). Operators may override with
  // A2A_GRPC_PUBLIC_URL.
  const app = new URL(appOrigin);
  const host = app.hostname.startsWith("app.") ? `a2a.${app.hostname.slice(4)}` : `a2a.${app.hostname}`;
  return `https://${host}`;
}

const derivedSchema = envSchema.transform((env) => {
  const app = new URL(env.APP_ORIGIN);
  const siteOrigin = env.SITE_ORIGIN ?? deriveSiteOrigin(env.APP_ORIGIN);
  const site = new URL(siteOrigin);
  return {
    ...env,
    // A2A public origin defaults to the app origin; the gRPC interface URL
    // defaults to a derived public host. Both are native defaults, not
    // capability switches (§21.1).
    A2A_PUBLIC_ORIGIN: env.A2A_PUBLIC_ORIGIN ?? env.APP_ORIGIN,
    A2A_GRPC_PUBLIC_URL: env.A2A_GRPC_PUBLIC_URL ?? deriveA2aGrpcUrl(env.APP_ORIGIN),
    SITE_ORIGIN: site.origin,
    APP_DOMAIN: app.hostname,
    SITE_DOMAIN: site.hostname,
  };
});

type AppEnv = z.infer<typeof derivedSchema>;

const secEdgarRuntimeEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]),
    SEC_EDGAR_USER_AGENT: z.string(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && /\.invalid\b/i.test(env.SEC_EDGAR_USER_AGENT)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SEC_EDGAR_USER_AGENT"],
        message: "Production Equity Research ingestion requires a real monitored SEC contact address",
      });
    }
  });
type SecEdgarRuntimeEnv = z.infer<typeof secEdgarRuntimeEnvSchema>;

/** Fail worker startup before native Equity Research ingestion can contact SEC. */
export function assertSecEdgarRuntimeContact(env: SecEdgarRuntimeEnv): void {
  secEdgarRuntimeEnvSchema.parse(env);
}

let cached: AppEnv | undefined;
export function getEnv(): AppEnv {
  if (cached) return cached;
  cached = derivedSchema.parse(process.env);
  return cached;
}

export function getApiKey(apiKeyEnv: string): string {
  const value = process.env[apiKeyEnv];
  if (!value) throw new Error(`Provider API key environment variable ${apiKeyEnv} is not configured`);
  return value;
}
