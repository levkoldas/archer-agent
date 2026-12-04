/**
 * Terminal opaque quote-handle lifecycle (§32, §34, §36, §77 of the Terminal
 * spec). Firm executable quote material is stored server-side in the
 * cache/rate-limit Valkey behind a cryptographically random 256-bit handle;
 * the browser never receives executable calldata and never supplies it back.
 *
 * Properties:
 *  - handle = randomBytes(32) — not a predictable sequence;
 *  - key = `rhac:cache:terminal:quote:<handle>`;
 *  - stored material includes a canonical material hash bound to the user,
 *    wallet, chain, asset, pair, amounts, slippage, provider, plan, multiplier
 *    and expiry (§77);
 *  - hard effective expiry (min of provider expiry / application maximum);
 *  - quote handle is bound to user + wallet;
 *  - prepare idempotency derives a DB client idempotency key from the handle
 *    so a double-click can never create duplicate action intents (§36).
 */
import { randomBytes } from "node:crypto";
import { getAddress, type Address } from "viem";
import {
  getEnv,
  stockTokenTerminalQuoteCacheKey,
  TERMINAL_QUOTE_PER_USER_WINDOW_MS,
} from "@robinhood-agent/config";
import { canonicalSerialize, hashHex } from "@robinhood-agent/chain";
import { getCacheRedis } from "@robinhood-agent/queue";
import { createLogger } from "@robinhood-agent/logging";
import { z } from "zod";
import { TerminalTradeError, type StockTokenTradeQuote, type StockTokenTradeSide } from "./stock-token-trading.js";

const log = createLogger({ component: "terminal-quotes" });

export interface StoredTerminalActionProposal {
  proposalId: string;
  kind: string;
  actionClass: string;
  expiresAt: string | null;
}

export interface StoredTerminalQuote {
  schemaVersion: 1;
  userId: string;
  walletAddress: Address;
  chainId: 4663;
  assetUid: string;
  stockTokenAddress: Address;
  side: StockTokenTradeSide;
  inputToken: Address;
  outputToken: Address;
  inputAmountBaseUnits: string;
  inputAmountHuman: string;
  slippageBps: number;
  provider: string;
  routeKind: string | null;
  actionProposal: StoredTerminalActionProposal;
  currentMultiplier: string | null;
  rhjReferenceGeneratedAt: string | null;
  rhjTradingHalt: boolean;
  materialHash: string;
  flowId: string;
  createdAt: string;
  expiresAt: string;
}

const storedTerminalQuoteSchema = z.object({
  schemaVersion: z.literal(1),
  userId: z.string().min(1),
  walletAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  chainId: z.literal(4663),
  assetUid: z.string().min(1),
  stockTokenAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  side: z.enum(["buy", "sell"]),
  inputToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  outputToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  inputAmountBaseUnits: z.string().min(1),
  inputAmountHuman: z.string().min(1),
  slippageBps: z.number().int().min(0).max(10_000),
  provider: z.string().min(1),
  routeKind: z.string().nullable(),
  actionProposal: z.object({
    proposalId: z.string().uuid(),
    kind: z.string().min(1),
    actionClass: z.string().min(1),
    expiresAt: z.iso.datetime().nullable(),
  }),
  currentMultiplier: z.string().nullable(),
  rhjReferenceGeneratedAt: z.string().nullable(),
  rhjTradingHalt: z.boolean(),
  materialHash: z.string().min(1),
  flowId: z.string().min(1),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
type StoredTerminalQuoteInput = Omit<
  StoredTerminalQuote,
  "materialHash" | "flowId" | "createdAt" | "expiresAt"
>;

export const TERMINAL_QUOTE_INTENT_IDEMPOTENCY_PREFIX = "terminal-quote:";

export function terminalQuoteIntentIdempotencyKey(quoteHandle: string): string {
  return `${TERMINAL_QUOTE_INTENT_IDEMPOTENCY_PREFIX}${quoteHandle}`;
}

export function createTerminalFlowId(): string {
  return crypto.randomUUID();
}

export function newQuoteHandle(): string {
  return randomBytes(32).toString("hex");
}

/** Canonical material hash over the fields that must not change (§77). */
export function terminalQuoteMaterialHash(input: StoredTerminalQuoteInput): string {
  const material = {
    schemaVersion: 1,
    userId: input.userId,
    walletAddress: getAddress(input.walletAddress),
    chainId: 4663,
    assetUid: input.assetUid,
    stockTokenAddress: getAddress(input.stockTokenAddress),
    side: input.side,
    inputToken: getAddress(input.inputToken),
    outputToken: getAddress(input.outputToken),
    inputAmountBaseUnits: input.inputAmountBaseUnits,
    inputAmountHuman: input.inputAmountHuman,
    slippageBps: input.slippageBps,
    provider: input.provider,
    routeKind: input.routeKind,
    actionProposal: input.actionProposal,
    currentMultiplier: input.currentMultiplier,
    rhjReferenceGeneratedAt: input.rhjReferenceGeneratedAt,
    rhjTradingHalt: input.rhjTradingHalt,
  };
  return hashHex(canonicalSerialize(material));
}

/** Flow-owner cache key: `rhac:cache:terminal:flow:<flowId>`. */
function terminalFlowOwnerCacheKey(flowId: string): string {
  return `rhac:cache:terminal:flow:${flowId}`;
}

/** Record the user that owns a Terminal flow so re-quotes can reuse it (§37). */
async function recordTerminalFlowOwner(flowId: string, userId: string): Promise<void> {
  const redis = getCacheRedis();
  await redis.set(terminalFlowOwnerCacheKey(flowId), userId, "EX", 3_600).catch(() => undefined);
}

/**
 * Verify a supplied flow id belongs to the user (re-quote after an approval
 * continues the same customer flow). Unknown/foreign flows are rejected so a
 * client can never inject grouping metadata into another user's activity.
 */
export async function terminalFlowOwnedBy(flowId: string, userId: string): Promise<boolean> {
  const redis = getCacheRedis();
  const owner = await redis.get(terminalFlowOwnerCacheKey(flowId)).catch(() => null);
  return owner === userId;
}

/**
 * Persist a firm quote behind a fresh opaque handle. `actionProposal` is the
 * server-owned proposal reference the execution system consumes; the public
 * response only carries display fields. `flowIdOverride` continues an
 * existing customer flow after an approval re-quote.
 */
export async function storeTerminalQuote(
  input: StoredTerminalQuoteInput,
  flowIdOverride?: string,
): Promise<{ quoteHandle: string; flowId: string; createdAt: string; expiresAt: string; materialHash: string }> {
  const env = getEnv();
  const quoteHandle = newQuoteHandle();
  const flowId = flowIdOverride ?? createTerminalFlowId();
  const createdAt = new Date();
  const quotedAt = createdAt.getTime();
  const providerDeadline = input.actionProposal.expiresAt === null
    ? Infinity
    : Date.parse(input.actionProposal.expiresAt);
  const deadline = Math.min(quotedAt + env.STOCK_TOKEN_TERMINAL_MAX_QUOTE_AGE_SECONDS * 1000, providerDeadline);
  if (!Number.isFinite(deadline) || deadline <= quotedAt) throw new TerminalTradeError("quote_expired");
  const expiresAt = new Date(deadline);
  const materialHash = terminalQuoteMaterialHash(input);
  const stored: StoredTerminalQuote = {
    ...input,
    materialHash,
    flowId,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
  const redis = getCacheRedis();
  const key = stockTokenTerminalQuoteCacheKey(quoteHandle);
  await redis.set(key, JSON.stringify(stored), "PXAT", deadline);
  await recordTerminalFlowOwner(flowId, input.userId);
  log.info(
    { flowId, assetUid: input.assetUid, side: input.side, provider: input.provider, quoteAgeMs: deadline - quotedAt },
    "terminal firm quote stored",
  );
  return {
    quoteHandle,
    flowId,
    createdAt: stored.createdAt,
    expiresAt: stored.expiresAt,
    materialHash,
  };
}

/** Load and validate a stored quote. Null when the handle is unknown/invalid. */
export async function loadStoredTerminalQuote(quoteHandle: string): Promise<StoredTerminalQuote | null> {
  if (!/^[0-9a-f]{64}$/.test(quoteHandle)) return null;
  const redis = getCacheRedis();
  const raw = await redis.get(stockTokenTerminalQuoteCacheKey(quoteHandle));
  if (!raw) return null;
  try {
    const parsed = storedTerminalQuoteSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      log.warn({ quoteHandle: quoteHandle.slice(0, 12) }, "stored terminal quote failed schema validation");
      return null;
    }
    // The schema validates the exact address/amount shapes; the concrete
    // branded types are asserted here.
    return parsed.data as StoredTerminalQuote;
  } catch {
    return null;
  }
}

/** Hard expiry check (§34). Provider expiry always wins if sooner. */
export function assertQuoteFresh(stored: StoredTerminalQuote, now: Date = new Date()): void {
  const deadline = Math.min(
    Date.parse(stored.expiresAt),
    stored.actionProposal.expiresAt === null ? Infinity : Date.parse(stored.actionProposal.expiresAt),
  );
  if (!Number.isFinite(deadline) || now.getTime() >= deadline) {
    throw new TerminalTradeError("quote_expired");
  }
}

/** Recompute and compare the material hash (§77). */
export function verifyQuoteMaterial(stored: StoredTerminalQuote): boolean {
  const recomputed = terminalQuoteMaterialHash({
    schemaVersion: 1,
    userId: stored.userId,
    walletAddress: stored.walletAddress,
    chainId: stored.chainId,
    assetUid: stored.assetUid,
    stockTokenAddress: stored.stockTokenAddress,
    side: stored.side,
    inputToken: stored.inputToken,
    outputToken: stored.outputToken,
    inputAmountBaseUnits: stored.inputAmountBaseUnits,
    inputAmountHuman: stored.inputAmountHuman,
    slippageBps: stored.slippageBps,
    provider: stored.provider,
    routeKind: stored.routeKind,
    actionProposal: stored.actionProposal,
    currentMultiplier: stored.currentMultiplier,
    rhjReferenceGeneratedAt: stored.rhjReferenceGeneratedAt,
    rhjTradingHalt: stored.rhjTradingHalt,
  });
  return recomputed === stored.materialHash;
}

/** Per-user firm-quote pacing (§44): ~1 active request/second, burst 2. */
export async function acquireTerminalQuotePermit(userId: string): Promise<void> {
  const redis = getCacheRedis();
  const key = `rhac:rate:terminal:quote:user:${userId}`;
  try {
    const [count] = await redis.increx(key, "PX", 2 * TERMINAL_QUOTE_PER_USER_WINDOW_MS, "ENX", "BYINT", 1);
    if (Number(count) > 2)
      throw new TerminalTradeError(
        "provider_rate_limited",
        "Too many quote requests. Wait a moment and try again.",
        429,
      );
  } catch (error) {
    if (error instanceof TerminalTradeError) throw error;
    log.warn(
      { error: error instanceof Error ? error.message : String(error) },
      "terminal quote pacing unavailable; proceeding",
    );
  }
}

/**
 * Low-cardinality Terminal metric counter (§92). Labels are never
 * high-cardinality identifiers (asset UIDs / wallet addresses / tx hashes go
 * in structured logs instead). Hour-bucketed Valkey counters follow the
 * existing Stock Token metric pattern.
 */
export async function recordTerminalMetric(
  name: string,
  labels: Record<string, string> = {},
  amount = 1,
): Promise<void> {
  const redis = getCacheRedis();
  const hour = Math.floor(Date.now() / 3_600_000);
  const labelSuffix =
    Object.keys(labels).length > 0
      ? `:${Object.entries(labels)
          .map(([key, value]) => `${key}=${value.replaceAll(/[^a-zA-Z0-9_-]/g, "_")}`)
          .join(":")}`
      : "";
  const key = `rhac:metrics:terminal:${name}${labelSuffix}:${hour}`;
  try {
    const pipeline = redis.pipeline();
    pipeline.incrby(key, amount);
    pipeline.expire(key, 3_600 * 2);
    await pipeline.exec();
  } catch {
    // Metrics are best-effort and never fail the request.
  }
}

export interface QuoteTradeReviewMaterial {
  quoteHandle: string;
  flowId: string;
  assetUid: string;
  stockTokenAddress: Address;
  side: StockTokenTradeSide;
  inputToken: Address;
  outputToken: Address;
  inputAmountBaseUnits: string;
  inputAmountHuman: string;
  slippageBps: number;
  provider: string;
  routeKind: string | null;
  actionProposal: StoredTerminalActionProposal;
  currentMultiplier: string;
  createdAt: string;
  expiresAt: string;
}

/** Build the review material for a firm quote (what the review UI needs). */
export function terminalQuoteReviewMaterial(
  quote: StockTokenTradeQuote,
  proposal: StoredTerminalActionProposal | null,
  metadata: { quoteHandle: string; flowId: string; slippageBps: number; createdAt: string; expiresAt: string },
): QuoteTradeReviewMaterial {
  const selected = quote.routerResult.selected;
  const selectedAction = quote.selectedAction;
  return {
    quoteHandle: metadata.quoteHandle,
    flowId: metadata.flowId,
    assetUid: quote.asset.uid,
    stockTokenAddress: quote.asset.tokenAddress,
    side: quote.side,
    inputToken: quote.sourceToken,
    outputToken: quote.destinationToken,
    inputAmountBaseUnits: quote.inputAmount.toString(),
    inputAmountHuman: quote.inputAmountHuman,
    slippageBps: metadata.slippageBps,
    provider: selected?.provider ?? "unknown",
    routeKind: selected?.routeKind ?? null,
    actionProposal:
      proposal ??
      (selectedAction
        ? {
            proposalId: selectedAction.proposal.proposalId,
            kind: selectedAction.proposal.kind,
            actionClass: selectedAction.proposal.actionClass,
            expiresAt: selectedAction.proposal.expiresAt,
          }
        : { proposalId: "", kind: "", actionClass: "", expiresAt: null }),
    currentMultiplier: quote.asset.currentMultiplier ?? "1",
    createdAt: metadata.createdAt,
    expiresAt: metadata.expiresAt,
  };
}

// ---------------------------------------------------------------------------
// Provider diagnostics (§91 of the Terminal spec). Internal operator surface:
// limiter budgets + current state, circuit state, recent 429 counters, market
// worker age (RHJ/DEX) and chain-action reconciliation lag. This makes "the
// provider key is broken" distinguishable from "no market route" without log
// archaeology. No high-cardinality identifiers are ever exposed.
// ---------------------------------------------------------------------------

export interface TerminalProviderDiagnostics {
  generatedAt: string;
  providers: Array<{
    provider: string;
    circuit: string;
    budget: { ratePerSecond: number; burst: number } | null;
    limiter: { configured: boolean; lastRetryAfterSeconds: number | null };
    last429Count: number;
  }>;
  market: {
    rhjAgeSeconds: number | null;
    dexAgeSeconds: number | null;
  };
  reconciliation: {
    pendingActionIntents: number;
  };
}

const DIAGNOSTIC_PROVIDERS = ["uniswap", "uniswapx"] as const;

export async function getTerminalProviderDiagnostics(): Promise<TerminalProviderDiagnostics> {
  const { providerRateBudget, providerCircuitState } = await import("@robinhood-agent/robinhood-chain");
  const { providerRateLimitKey } = await import("@robinhood-agent/config");
  const redis = getCacheRedis();

  const providers: TerminalProviderDiagnostics["providers"] = [];
  for (const provider of DIAGNOSTIC_PROVIDERS) {
    const key = providerRateLimitKey(provider, "default", "swap");
    let limiterState: string | null;
    try {
      limiterState = await redis.get(key);
    } catch {
      limiterState = null;
    }
    const budget = providerRateBudget(provider);
    let lastRetryAfterSeconds: number | null = null;
    if (limiterState) {
      const tat = Number.parseFloat(limiterState);
      if (Number.isFinite(tat)) {
        lastRetryAfterSeconds = Math.max(0, Math.ceil(tat - Date.now() / 1000));
      }
    }
    providers.push({
      provider,
      circuit: providerCircuitState(provider),
      budget,
      limiter: {
        configured: limiterState !== null,
        lastRetryAfterSeconds,
      },
      last429Count: await countMetric(`provider_rate_limited_total:provider=${provider}`),
    });
  }

  let rhjAgeSeconds: number | null = null;
  let dexAgeSeconds: number | null = null;
  try {
    const { getCachedStockTokenRhjPriceUniverse } = await import("./stock-token-rhj-prices.js");
    const universe = await getCachedStockTokenRhjPriceUniverse(4663);
    if (universe) rhjAgeSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(universe.generatedAt)) / 1000));
  } catch {
    rhjAgeSeconds = null;
  }
  try {
    const { getCachedStocksOverview } = await import("./stock-token-overview.js");
    const overview = await getCachedStocksOverview(4663);
    if (overview) dexAgeSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(overview.generatedAt)) / 1000));
  } catch {
    dexAgeSeconds = null;
  }

  let pendingActionIntents: number;
  try {
    const { db, schema } = await import("@robinhood-agent/db");
    const { inArray } = await import("drizzle-orm");
    const rows = await db
      .select({ id: schema.chainActionIntent.id })
      .from(schema.chainActionIntent)
      .where(
        inArray(schema.chainActionIntent.status, [
          "draft",
          "awaiting_approval",
          "approved",
          "submitted",
          "soft_confirmed",
          "unknown",
          "reconciliation_required",
        ]),
      )
      .limit(10_000);
    pendingActionIntents = rows.length;
  } catch {
    pendingActionIntents = 0;
  }

  return {
    generatedAt: new Date().toISOString(),
    providers,
    market: { rhjAgeSeconds, dexAgeSeconds },
    reconciliation: { pendingActionIntents },
  };
}

async function countMetric(prefix: string): Promise<number> {
  try {
    const redis = getCacheRedis();
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length === 0) return 0;
    const values = await redis.mget(keys);
    return values.reduce((total, value) => total + (value ? Number.parseInt(value, 10) || 0 : 0), 0);
  } catch {
    return 0;
  }
}
