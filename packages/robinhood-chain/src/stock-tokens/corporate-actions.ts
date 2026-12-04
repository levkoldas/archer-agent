/**
 * Stock Token price & corporate-action semantics (§17.4, §17.5). RHJ
 * `/prices/{symbol}` is the raw underlying-equity bid/ask (NOT multiplier
 * adjusted); Archer derives the Stock Token reference value by applying the
 * registry `currentMultiplier`. DEX Screener supplies selected-pair DEX
 * execution-market data, and Blockscout supplies onchain state only — it is
 * not a Stock Token market-price source. Every price carries explicit
 * provenance semantics and the series must never be silently mixed.
 */
import {
  parseForwardCompatibleEnum,
  rhjClient,
  stockTokenStatusSchema,
  corporateActionTypeSchema,
  type CorporateActionType,
  type RhjPriceReadOptions,
} from "./rhj-client.js";

type PriceSemantics =
  | "rhj_raw_underlying_equity"
  | "rhj_reference_value"
  | "dex_execution_market_price"
  | "protocol_swap_quote";

interface ProvenancedPrice {
  value: string;
  source: "rhj" | "dexscreener" | "protocol";
  semantics: PriceSemantics;
  updatedAt: string;
  observedAt: string;
  /** RHJ generatedAt freshness field when present. */
  generatedAt?: string;
  /** Raw underlying-equity bid, passed through as-is (not multiplier-adjusted). */
  bid?: string;
  /** Raw underlying-equity ask, passed through as-is (not multiplier-adjusted). */
  ask?: string;
  /** Underlying daily trading volume ("0" when unavailable). */
  dailyTradingVolume?: string;
  /** True when the asset has an active trading halt. */
  isTradingHalt?: boolean;
}

/**
 * RHJ underlying quote for a Stock Token (§17.4). Never multiplier-adjusted.
 * The documented /prices endpoint exposes raw underlying-equity bid/ask (no
 * previous close or day change), so `value` is derived from bid/ask and the
 * full bid/ask/halt surface is carried for the agent to answer bid/ask
 * questions directly.
 */
export async function getRhjUnderlyingQuote(symbol: string, options: RhjPriceReadOptions = {}): Promise<ProvenancedPrice> {
  const { observation } = await rhjClient.getPriceObservation(symbol, options);
  const price = observation.payload;
  const value = price.bid ?? price.ask;
  if (!value || price.currency !== "USD") {
    throw new Error(`No RHJ underlying quote available for ${symbol}`);
  }
  return {
    value,
    source: "rhj",
    semantics: "rhj_raw_underlying_equity",
    updatedAt: price.generatedAt ?? observation.originObservedAt,
    observedAt: observation.originObservedAt,
    ...(price.bid !== undefined ? { bid: price.bid } : {}),
    ...(price.ask !== undefined ? { ask: price.ask } : {}),
    ...(price.dailyTradingVolume !== undefined ? { dailyTradingVolume: price.dailyTradingVolume } : {}),
    ...(price.isTradingHalt !== undefined ? { isTradingHalt: price.isTradingHalt } : {}),
    ...(price.generatedAt ? { generatedAt: price.generatedAt } : {}),
  };
}

interface CorporateAction {
  id: string;
  symbol: string;
  type: CorporateActionType | "unknown";
  status?: string;
  deployments: Array<{ chainId: number; contractAddress: string }>;
  effectiveAt?: string;
  announcedAt?: string;
  details: Record<string, unknown>;
  generatedAt?: string;
}

/**
 * Corporate actions with forward-compatible type parsing (§17.5). The RHJ
 * endpoint always returns the full list; an optional `symbol`/`limit` filter
 * is applied before response shaping so non-matching rows are never mapped.
 */
export async function listCorporateActions(symbol?: string, limit?: number, chainId?: number): Promise<CorporateAction[]> {
  return readCorporateActions(symbol, limit, chainId, false);
}

async function readCorporateActions(symbol: string | undefined, limit: number | undefined, chainId: number | undefined, pendingOnly: boolean): Promise<CorporateAction[]> {
  const actions = await rhjClient.getCorporateActions();
  const normalizedSymbol = symbol?.trim().toUpperCase();
  const filtered = actions.filter(action =>
    (!pendingOnly || action.status === "in_progress") &&
    (normalizedSymbol === undefined || action.symbol.toUpperCase() === normalizedSymbol) &&
    (chainId === undefined || action.deployments.some(deployment => deployment.chainId === chainId))
  );
  const bounded = limit === undefined ? filtered : filtered.slice(0, limit);
  return bounded.map((action) => ({
    id: action.id,
    symbol: action.symbol,
    deployments: action.deployments,
    type: parseForwardCompatibleEnum(corporateActionTypeSchema, action.type),
    ...(action.status ? { status: action.status } : {}),
    ...(action.effectiveAt ? { effectiveAt: action.effectiveAt } : {}),
    ...(action.announcedAt ? { announcedAt: action.announcedAt } : {}),
    details: action.details ?? {},
    ...(action.generatedAt ? { generatedAt: action.generatedAt } : {}),
  }));
}

/** RHJ in-progress actions, including actions without a scheduled date. */
export async function listPendingCorporateActions(symbol?: string, limit?: number, chainId?: number): Promise<CorporateAction[]> {
  return readCorporateActions(symbol, limit, chainId, true);
}
export { parseForwardCompatibleEnum, stockTokenStatusSchema };
