import { recordExternalReadEvent } from "@robinhood-agent/cache";
import { Decimal } from "decimal.js";
import { deferProviderRequests, waitForPermit } from "../http/distributed-limiter.js";
import { boundedBody, externalReadCache, fingerprint, jsonCodec, policies, delay, httpCacheAdmission, type CachePolicy, type ReadMode } from "@robinhood-agent/cache";
/**
 * RHJ REST client (§17.1). Robinhood's Stock Token REST surface:
 *
 *   GET https://api.robinhood.com/rhj/assets
 *   GET https://api.robinhood.com/rhj/prices/{symbol}
 *   GET https://api.robinhood.com/rhj/corporate-actions
 *
 * Rate limit: 60 req/s. /prices caches ~15s upstream; /corporate-actions ~1h.
 *
 * The wire payloads are validated against the CURRENT documented schema and
 * then normalized into the internal shapes below. The client is the
 * normalization boundary: consumers never see raw wire fields such as
 * `tokenSymbol`, `contractAddress`, `logoUrl`, `corpActions` or the
 * `ASSET_STATUS_*` / `CORPORATE_ACTION_TYPE_*` prefixed enums.
 *
 * Runtime Zod validation, forward-compatible enum parsing, and generatedAt
 * freshness handling are mandatory.
 */
import { z } from "zod";
import { getEnv, RHJ_BASE_URL } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "rhj-client" });

// ---------------------------------------------------------------------------
// Internal (normalized) schemas (§17.1)
// ---------------------------------------------------------------------------

export const stockTokenStatusSchema = z.enum(["active", "inactive", "suspended", "pending"]);
type StockTokenStatus = z.infer<typeof stockTokenStatusSchema>;

export const corporateActionTypeSchema = z.enum([
  "forward_split",
  "reverse_split",
  "cash_dividend",
  "stock_dividend",
  "spin_off",
  "cash_merger",
  "stock_merger",
  "stock_and_cash_merger",
  "redemption",
  "name_change",
  "worthless_removal",
  "rights_distribution",
  "unit_split",
]);
export type CorporateActionType = z.infer<typeof corporateActionTypeSchema>;

/** Forward-compatible enum: unknown values parse to a tagged unknown. */
export function parseForwardCompatibleEnum<T extends string>(schema: z.ZodType<T>, value: string): T | "unknown" {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : "unknown";
}

export const stockTokenAssetSchema = z.object({
  uid: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  symbol: z.string().min(1),
  name: z.string().min(1),
  deployments: z
    .array(
      z.object({
        chainId: z.number().int(),
        address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      }),
    )
    .default([]),
  currentMultiplier: z.string().optional(),
  /** Optional future/partner underlier identifier. Current public RHJ docs do
   * not expose an ISIN, so consumers must never synthesize one. */
  isin: z.string().regex(/^[A-Z]{2}[A-Z0-9]{9}\d$/).optional(),
  pendingMultiplier: z.string().nullable().optional(),
  pendingMultiplierEffectiveAt: z.string().nullable().optional(),
  status: z.string().default("active"),
  rawStatus: z.string().optional(),
  logo: z.string().url().optional(),
  tradingCapabilities: z
    .array(
      z.object({
        capability: z.string(),
        value: z.union([z.boolean(), z.string()]).optional(),
      }),
    )
    .optional(),
  generatedAt: z.string().optional(),
  sourceVersion: z.string().optional(),
});
export type RhjStockTokenAsset = z.infer<typeof stockTokenAssetSchema>;

const wireStockTokenDeploymentSchema = z.object({
  contractAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  chainId: z.number().int(),
});

export const stockTokenPriceSchema = z.object({
  symbol: z.string().min(1),
  deployments: z.array(wireStockTokenDeploymentSchema),
  bid: z.string().optional(),
  ask: z.string().optional(),
  currency: z.string().optional(),
  dailyTradingVolume: z.string().optional(),
  isTradingHalt: z.boolean().optional(),
  generatedAt: z.string().optional(),
});
export type RhjStockTokenPrice = z.infer<typeof stockTokenPriceSchema>;

const corporateActionSchema = z.object({
  id: z.string().min(1),
  symbol: z.string().min(1),
  type: z.string().min(1),
  rawType: z.string().optional(),
  rawStatus: z.string().nullable().optional(),
  deployments: z.array(wireStockTokenDeploymentSchema).default([]),
  status: z.string().optional(),
  effectiveAt: z.string().optional(),
  announcedAt: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  generatedAt: z.string().optional(),
});
type RhjCorporateAction = z.infer<typeof corporateActionSchema>;

// ---------------------------------------------------------------------------
// Wire schemas — the documented Robinhood API plus observed forward-compatible
// variants from the live endpoint (§17.1). Normalization below maps them into
// the internal shapes above. A wire field that drifts from these accepted
// shapes fails loudly at runtime rather than being silently dropped.
// ---------------------------------------------------------------------------

const wireTradingCapabilityValueSchema = z.union([z.boolean(), z.string(), z.null()]);
const wireTradingSessionCapabilitiesSchema = z.object({
  whole: z.string().nullable().optional(),
  fractional: z.string().nullable().optional(),
});
const wireCurrentTradingCapabilitiesSchema = z
  .object({
    fractionalTradability: z.string().nullable().optional(),
    allDayTradability: z.string().nullable().optional(),
    extendedHoursFractionalTradability: z.boolean().nullable().optional(),
  })
  .passthrough();
const wireTradingCapabilitiesSchema = z.union([
  // Current Robinhood-documented shape.
  wireCurrentTradingCapabilitiesSchema,
  // Tolerate older/forward-compatible scalar capability maps.
  z.record(z.string(), wireTradingCapabilityValueSchema),
  // Tolerate the session-scoped shape previously emitted by RHJ.
  z.record(z.string(), wireTradingSessionCapabilitiesSchema),
]);

const wireStockTokenAssetSchema = z.object({
  // RHJ id is the bytes32 value returned by the Stock Token contract uid().
  id: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  tokenSymbol: z.string().min(1),
  tokenName: z.string().min(1),
  // Not present in the current public contract. Explicitly accepted so an
  // authoritative future addition can flow through without relaxing the wire
  // schema or guessing from ticker/name.
  isin: z.string().regex(/^[A-Za-z]{2}[A-Za-z0-9]{9}\d$/).optional(),
  underlyingIsin: z.string().regex(/^[A-Za-z]{2}[A-Za-z0-9]{9}\d$/).optional(),
  deployments: z.array(wireStockTokenDeploymentSchema).default([]),
  currentMultiplier: z.string().optional(),
  /** Empty string when no multiplier change is pending. */
  pendingMultiplier: z.string().optional(),
  /** Present only while a multiplier change is pending. */
  pendingMultiplierEffectiveTime: z.string().optional(),
  logoUrl: z.string().url().optional(),
  /** Underlier trading capabilities echoed verbatim; omitted when unresolvable. */
  tradingCapabilities: wireTradingCapabilitiesSchema.nullable().optional(),
  status: z.string().default("ASSET_STATUS_UNSPECIFIED"),
  generatedAt: z.string().optional(),
});

const rhjAssetsResponseSchema = z.object({
  assets: z.array(wireStockTokenAssetSchema),
  generatedAt: z.string().optional(),
});

const wireStockTokenQuoteSchema = z.object({
  tokenSymbol: z.string().min(1),
  deployments: z.array(wireStockTokenDeploymentSchema).default([]),
  bid: z.string().optional(),
  ask: z.string().optional(),
  currency: z.string().optional(),
  dailyTradingVolume: z.string().optional(),
  isTradingHalt: z.boolean().optional(),
  generatedAt: z.string().optional(),
});

const rhjPricesResponseSchema = z.object({
  quotes: z.array(wireStockTokenQuoteSchema),
  generatedAt: z.string().optional(),
});

const wireCorporateActionSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  status: z.string().optional(),
  processDate: z
    .object({ year: z.number().int(), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31) })
    .nullable().optional(),
  tokenSymbol: z.string().min(1),
  deployments: z.array(wireStockTokenDeploymentSchema).default([]),
  details: z.record(z.string(), z.unknown()).optional(),
  generatedAt: z.string().optional(),
});

const rhjCorporateActionsResponseSchema = z.object({
  corpActions: z.array(wireCorporateActionSchema),
  generatedAt: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Wire → internal normalization
// ---------------------------------------------------------------------------

function normalizeStockTokenStatus(status: string): StockTokenStatus | "unknown" {
  const stripped = status.replace(/^ASSET_STATUS_/, "").toLowerCase();
  return parseForwardCompatibleEnum(stockTokenStatusSchema, stripped);
}

function normalizeCorporateActionType(type: string): CorporateActionType | "unknown" {
  const stripped = type.replace(/^CORPORATE_ACTION_TYPE_/, "").toLowerCase();
  return parseForwardCompatibleEnum(corporateActionTypeSchema, stripped);
}

function processDateToIso(date: { year: number; month: number; day: number } | null | undefined): string | undefined {
  if (!date) return undefined;
  const pad = (value: number) => String(value).padStart(2, "0");
  return z.iso.date().parse(`${String(date.year).padStart(4, "0")}-${pad(date.month)}-${pad(date.day)}`);
}

function normalizeStockTokenAsset(
  asset: z.infer<typeof wireStockTokenAssetSchema>,
  responseGeneratedAt?: string,
): RhjStockTokenAsset {
  const generatedAt = asset.generatedAt ?? responseGeneratedAt;
  const isin = (asset.isin ?? asset.underlyingIsin)?.toUpperCase();
  return {
    uid: asset.id,
    symbol: asset.tokenSymbol,
    name: asset.tokenName,
    ...(isin ? { isin } : {}),
    deployments: asset.deployments.map((deployment) => ({
      chainId: deployment.chainId,
      address: deployment.contractAddress,
    })),
    currentMultiplier: asset.currentMultiplier,
    pendingMultiplier: asset.pendingMultiplier && asset.pendingMultiplier.length > 0 ? asset.pendingMultiplier : null,
    pendingMultiplierEffectiveAt: asset.pendingMultiplierEffectiveTime ?? null,
    status: normalizeStockTokenStatus(asset.status),
    rawStatus: asset.status,
    ...(asset.logoUrl ? { logo: asset.logoUrl } : {}),
    tradingCapabilities: normalizeTradingCapabilities(asset.tradingCapabilities),
    ...(generatedAt ? { generatedAt, sourceVersion: `rhj-assets:${generatedAt}` } : {}),
  };
}

function normalizeTradingCapabilities(
  capabilities: z.infer<typeof wireTradingCapabilitiesSchema> | null | undefined,
): Array<{ capability: string; value?: string | boolean }> | undefined {
  if (!capabilities) return undefined;
  // Index the record directly instead of Object.entries: indexed access over the
  // two-record union yields the per-value type (scalar | session) that the
  // narrowing below relies on, while Object.entries flattens it to `any`.
  const result: Array<{ capability: string; value?: string | boolean }> = [];
  const record = capabilities as Record<
    string,
    string | boolean | null | { whole?: string | null; fractional?: string | null }
  >;
  for (const capability of Object.keys(record)) {
    const value = record[capability];
    if (value === undefined) continue; // Object.keys keys are always present
    if (typeof value === "string" || typeof value === "boolean") {
      result.push({ capability, value });
    } else if (value === null) {
      result.push({ capability });
    } else {
      // Session shape: scope (whole/fractional) -> trading status.
      for (const [scope, status] of Object.entries(value)) {
        result.push({
          capability: `${capability}.${scope}`,
          ...(status !== null && status !== undefined ? { value: status } : {}),
        });
      }
    }
  }
  return result;
}

function normalizeStockTokenQuote(quote: z.infer<typeof wireStockTokenQuoteSchema>): RhjStockTokenPrice {
  return {
    symbol: quote.tokenSymbol,
    deployments: quote.deployments,
    ...(quote.bid !== undefined ? { bid: quote.bid } : {}),
    ...(quote.ask !== undefined ? { ask: quote.ask } : {}),
    ...(quote.currency !== undefined ? { currency: quote.currency } : {}),
    ...(quote.dailyTradingVolume !== undefined ? { dailyTradingVolume: quote.dailyTradingVolume } : {}),
    ...(quote.isTradingHalt !== undefined ? { isTradingHalt: quote.isTradingHalt } : {}),
    ...(quote.generatedAt !== undefined
      ? { generatedAt: new Date(z.iso.datetime({ offset: true }).parse(quote.generatedAt)).toISOString() }
      : {}),
  };
}

function normalizeCorporateAction(action: z.infer<typeof wireCorporateActionSchema>): RhjCorporateAction {
  const effectiveAt = processDateToIso(action.processDate);
  return corporateActionSchema.parse({
    id: action.id,
    symbol: action.tokenSymbol,
    type: normalizeCorporateActionType(action.type),
    rawType: action.type,
    rawStatus: action.status ?? null,
    deployments: action.deployments,
    ...(action.status ? { status: action.status.replace(/^CORPORATE_ACTION_STATUS_/, "").toLowerCase() } : {}),
    ...(effectiveAt ? { effectiveAt } : {}),
    details: action.details ?? {},
    ...(action.generatedAt ? { generatedAt: action.generatedAt } : {}),
  });
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export type RhjReadOptions = { mode?: ReadMode; signal?: AbortSignal };
export type RhjPriceReadOptions = RhjReadOptions & {
  deployment?: { chainId: number; tokenAddress: string };
};
interface RhjClientOptions { baseUrl?: string; timeoutMs?: number; retries?: number; cache?: boolean }

class RhjHttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs: number) { super(`RHJ returned HTTP ${status}`); }
}
class RhjClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly cacheEnabled: boolean;

  constructor(options: RhjClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? RHJ_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.retries = options.retries ?? 2;
    this.cacheEnabled = options.cache ?? true;
  }

  private async request<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal) {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      await waitForPermit("rhj", "public-read", { ratePerSecond: 40, burst: 4 }, { timeoutMs: 10_000, abortSignal: signal });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        recordExternalReadEvent({ policy: "transport.read", provider: "rhj", outcome: "transport_attempt", durationMs: 0 });
        const started = performance.now();
        const response = await fetch(`${this.baseUrl}${path}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.any([signal, controller.signal]),
          cache: "no-store",
        });
        const timing = { receivedAt: Date.now(), responseDelayMs: performance.now() - started };
        if (!response.ok) {
          const retry = response.headers.get("retry-after"), milliseconds = retry ? /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now() : 0;
          const retryAfterMs = Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0;
          await response.body?.cancel();
          if (response.status === 429) {
            await deferProviderRequests("rhj", "public-read", Math.max(1000 * 2 ** attempt, retryAfterMs));
          }
          throw new RhjHttpError(response.status, retryAfterMs);
        }
        const payload = await (async () => {
          const text = Buffer.from(await boundedBody(response, 4 * 1024 * 1024, AbortSignal.any([signal, controller.signal]))).toString("utf8");
          // Node 24 supplies the original JSON numeric token to the reviver.
          // Keep financial values as exact decimal strings; structural integers remain numbers.
          return JSON.parse(text, (field: string, value: unknown, context?: { source: string }) => typeof value === "number" && !["chainId", "year", "month", "day"].includes(field) && context?.source ? new Decimal(context.source).toFixed() : value) as unknown;
        })().finally(() => clearTimeout(timer));
        const parsed = schema.parse(payload);
        signal.throwIfAborted();
        return { payload: parsed, headers: response.headers, timing };
      } catch (error) {
        clearTimeout(timer);
        signal.throwIfAborted();
        if (error instanceof RhjHttpError && (error.status < 500 && error.status !== 429 || error.retryAfterMs > 4000)) throw error;
        // A schema mismatch means Robinhood's API drifted from the documented
        // wire schema. Fail loudly with the offending fields so the drift is
        // never silently concealed from operators.
        if (error instanceof z.ZodError) {
          const issues = error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`);
          log.error({ path, issues }, "RHJ response failed runtime schema validation");
          throw new Error(`RHJ ${path} response did not match the documented schema`, { cause: error });
        }
        if (error instanceof SyntaxError) throw new Error(`RHJ ${path} returned malformed JSON`, { cause: error });
        lastError = error;
        if (attempt < this.retries) {
          await delay(Math.max(250 * 2 ** attempt, error instanceof RhjHttpError ? error.retryAfterMs : 0) + Math.floor(Math.random() * 100), signal);
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`RHJ request failed: ${path}`);
  }

  private observe<W, T>(path: string, wire: z.ZodType<W>, decoder: z.ZodType<T>, normalize: (value: W) => T, policy: CachePolicy, options: RhjReadOptions) {
    return externalReadCache.read({
      identity: { environment: getEnv().NODE_ENV, provider: "rhj", operation: path, configuration: fingerprint(this.baseUrl), decoderVersion: "4", scope: "public", revision: "0", arguments: {} },
      policy, codec: jsonCodec(decoder), mode: this.cacheEnabled ? options.mode ?? "normal" : "strict", ...(options.signal ? { signal: options.signal } : {}),
      loader: async signal => {
        const result = await this.request(path, wire, signal);
        const payload = decoder.parse(normalize(result.payload));
        const source = payload && typeof payload === "object" && "generatedAt" in payload ? z.iso.datetime().safeParse(payload.generatedAt) : null;
        return { payload, sourceAsOf: source?.success ? source.data : null, ...httpCacheAdmission(result.headers, policy.freshForMs, result.timing) };
      },
    });
  }
  getAssetsObservation(options: RhjReadOptions = {}) {
    return this.observe("/assets", rhjAssetsResponseSchema, z.array(stockTokenAssetSchema), response => response.assets.map(asset => normalizeStockTokenAsset(asset, response.generatedAt)), policies.rhjAssets, options);
  }
  async getAssets(options: RhjReadOptions = {}): Promise<RhjStockTokenAsset[]> {
    return (await this.getAssetsObservation(options)).observation.payload;
  }
  async getPriceObservation(symbol: string, options: RhjPriceReadOptions = {}) {
    const normalized = symbol.trim().toUpperCase();
    const result = await this.observe(`/prices/${encodeURIComponent(normalized)}`, rhjPricesResponseSchema, stockTokenPriceSchema, response => {
      const quote = response.quotes[0];
      if (response.quotes.length !== 1 || quote?.tokenSymbol.toUpperCase() !== normalized) {
        throw new Error(`No unambiguous RHJ price quote returned for ${normalized}`);
      }
      return normalizeStockTokenQuote(quote);
    }, policies.rhjPrices, options);
    const target = options.deployment;
    if (target) {
      const deployments = result.observation.payload.deployments.filter(deployment => deployment.chainId === target.chainId);
      if (deployments.length !== 1 || deployments[0]?.contractAddress.toLowerCase() !== target.tokenAddress.toLowerCase()) {
        throw new Error(`RHJ price quote deployment does not match ${normalized} on chain ${target.chainId}`);
      }
    }
    return result;
  }
  async getPrice(symbol: string, options: RhjPriceReadOptions = {}): Promise<RhjStockTokenPrice> {
    return (await this.getPriceObservation(symbol, options)).observation.payload;
  }
  getCorporateActionsObservation(options: RhjReadOptions = {}) {
    return this.observe("/corporate-actions", rhjCorporateActionsResponseSchema, z.array(corporateActionSchema), response => response.corpActions.map(normalizeCorporateAction), policies.rhjActions, options);
  }
  async getCorporateActions(options: RhjReadOptions = {}): Promise<RhjCorporateAction[]> {
    return (await this.getCorporateActionsObservation(options)).observation.payload;
  }
}

export const rhjClient = new RhjClient();
