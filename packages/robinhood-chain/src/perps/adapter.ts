/**
 * Account-level perpetual abstraction (§28–§30). Lighter and Arcus satisfy
 * the same UI/agent semantics; perps-specific data never lives in generic
 * chain-action tables.
 *
 * Adapters are read/plan oriented: they never submit signed state-changing
 * requests themselves. Order execution is expressed as an `ExecutionPlan` —
 * a `provider_authorization` for protocol-native Lighter orders, or a
 * `transaction` for EVM margin calls — that the caller authorizes and the
 * chain-service/worker executes.
 */
import { zeroAddress, type Address } from "viem";
import type { ExecutionPlan } from "@robinhood-agent/chain";

export interface PerpsCapabilities {
  provider: string;
  enabled: boolean;
  markets: boolean;
  orders: boolean;
  margin: boolean;
  positions: boolean;
  funding: boolean;
  liquidation: boolean;
  /** Per-key nonce API-key auth is available (Lighter account key slots). */
  apiKeys?: boolean;
  /** Provider WebSocket streaming is available. */
  streaming?: boolean;
  /** Status per §31 capability model. */
  status:
    | "available"
    | "available_with_wallet"
    | "eligibility_required"
    | "provider_config_required"
    | "documentation_required"
    | "disabled";
}

export interface PerpMarket {
  id: string;
  name: string;
  baseToken: Address;
  quoteToken: Address;
  /** Current mark price in quote decimals. */
  markPrice: string;
  indexPrice?: string;
  fundingRatePerHour?: string;
  openInterest?: string;
  maxLeverage?: number;
  minOrderSize?: string;
  status: "trading" | "halted" | "delisted";
}

interface PerpMargin {
  /** Collateral token (typically USDG). */
  collateralToken: Address;
  balance: string;
  available: string;
}

interface PerpPosition {
  marketId: string;
  size: string;
  entryPrice: string;
  markPrice: string;
  unrealizedPnl: string;
  liquidationPrice?: string;
  margin: string;
  leverage: number;
}

export interface PerpOrderInput {
  marketId: string;
  side: "long" | "short";
  orderType: "market" | "limit";
  size: string;
  price?: string;
  leverage?: number;
  reduceOnly?: boolean;
}

export interface PerpOrderQuote {
  provider: string;
  marketId: string;
  side: "long" | "short";
  size: string;
  estimatedFillPrice: string;
  estimatedMargin: string;
  fees: string;
  executionPlan: ExecutionPlan;
}

export interface PerpExecutionState {
  orderId?: string;
  status: "open" | "filled" | "partially_filled" | "cancelled" | "expired" | "unknown";
  fillPrice?: string;
  filledSize?: string;
}

/**
 * Full account state returned by `getAccountState`. Superset of the legacy
 * `{margin, positions}` shape: `orders` lists open/working account orders.
 */
export interface PerpAccountState {
  margin: PerpMargin;
  positions: PerpPosition[];
  orders: Array<{
    orderId: string;
    marketId: string;
    side: "long" | "short";
    size: string;
    price?: string;
    status: string;
  }>;
}

export interface PerpFill {
  orderId: string;
  marketId: string;
  side: "long" | "short";
  size: string;
  price: string;
  fee: string;
  filledAt: string;
}

export interface PerpStreamHandles {
  prices: () => Promise<void>;
  orderBooks: () => Promise<void>;
  accountState: (address: Address) => Promise<void>;
  close: () => Promise<void>;
}

/** Registration input for provider API-key slots (Lighter account key slots). */
export interface PerpApiKeyRegistration {
  userId: string;
  wallet: Address;
}

/**
 * Resolved API-key slot. `secretReference` is an opaque reference to the
 * stored secret — adapters never hold (or see) the secret itself.
 */
export interface PerpApiKeyRecord {
  /** Provider-scoped key slot index (Lighter account key slot). */
  apiKeyIndex: number;
  publicKey: string;
  secretReference: string;
}

/** Lighter account discovery reference: account → subaccount. */
export interface LighterAccountRef {
  accountIndex: number;
  subaccountIndex: number;
}

interface PerpsAdapter {
  provider: string;
  capabilities(): Promise<PerpsCapabilities>;
  listMarkets(): Promise<PerpMarket[]>;
  getAccountState(address: Address): Promise<PerpAccountState>;
  quoteOrder(input: PerpOrderInput): Promise<PerpOrderQuote>;
  buildOrder(input: PerpOrderInput): Promise<ExecutionPlan>;
  cancelOrder(orderId: string): Promise<ExecutionPlan>;
  closePosition(marketId: string, size: string): Promise<ExecutionPlan>;
  depositMargin(amount: string, token: Address): Promise<ExecutionPlan>;
  withdrawMargin(amount: string, token: Address): Promise<ExecutionPlan>;
  reconcile(orderId: string): Promise<PerpExecutionState>;
  /** Best-effort order book depth (provider-dependent). */
  getOrderBook?(marketId: string): Promise<PerpOrderBookLevel[]>;
  /** Hourly funding rate for a market (provider-dependent). */
  getFundingRate?(marketId: string): Promise<string>;
  /** Recent fills, optionally scoped to one order. */
  getFills?(orderId?: string): Promise<PerpFill[]>;
  /** Resolve/register the caller's provider API-key slot. */
  registerApiKey?(registration: PerpApiKeyRegistration): Promise<PerpApiKeyRecord>;
  /** Next unused nonce for an authenticated request context. */
  getNextNonce?(auth: unknown): Promise<bigint>;
  /** Open provider streaming handles. */
  stream?(): Promise<PerpStreamHandles>;
}

export interface PerpOrderBookLevel {
  price: string;
  size: string;
}

/**
 * Base adapter with fail-closed default implementations for the optional
 * methods, so providers that do not implement a feature reject clearly
 * instead of advertising it.
 */
export abstract class BasePerpsAdapter implements PerpsAdapter {
  abstract readonly provider: string;
  abstract capabilities(): Promise<PerpsCapabilities>;
  abstract listMarkets(): Promise<PerpMarket[]>;
  abstract getAccountState(address: Address): Promise<PerpAccountState>;
  abstract quoteOrder(input: PerpOrderInput): Promise<PerpOrderQuote>;
  abstract buildOrder(input: PerpOrderInput): Promise<ExecutionPlan>;
  abstract cancelOrder(orderId: string): Promise<ExecutionPlan>;
  abstract closePosition(marketId: string, size: string): Promise<ExecutionPlan>;
  abstract depositMargin(amount: string, token: Address): Promise<ExecutionPlan>;
  abstract withdrawMargin(amount: string, token: Address): Promise<ExecutionPlan>;
  abstract reconcile(orderId: string): Promise<PerpExecutionState>;

  getOrderBook(marketId: string): Promise<PerpOrderBookLevel[]> {
    return Promise.reject(
      new Error(`${this.provider}: order books are not exposed by this adapter (marketId=${marketId})`),
    );
  }

  getFundingRate(marketId: string): Promise<string> {
    return Promise.reject(
      new Error(`${this.provider}: funding rates are not exposed by this adapter (marketId=${marketId})`),
    );
  }

  getFills(orderId?: string): Promise<PerpFill[]> {
    const scope = orderId === undefined ? "(all orders)" : `orderId=${orderId}`;
    return Promise.reject(new Error(`${this.provider}: fills are not exposed by this adapter (${scope})`));
  }

  registerApiKey(registration: PerpApiKeyRegistration): Promise<PerpApiKeyRecord> {
    return Promise.reject(
      new Error(
        `${this.provider}: API-key registration is not supported by this adapter (userId=${registration.userId})`,
      ),
    );
  }

  getNextNonce(auth: unknown): Promise<bigint> {
    const kind = typeof auth === "object" && auth !== null ? "context" : typeof auth;
    return Promise.reject(
      new Error(`${this.provider}: nonce management is not supported by this adapter (auth=${kind})`),
    );
  }

  stream(): Promise<PerpStreamHandles> {
    return Promise.reject(new Error(`${this.provider}: streaming is not supported by this adapter`));
  }
}

// ---------------------------------------------------------------------------
// Defensive API-response parsing (shared by the Lighter and Arcus adapters).
// Responses are treated as `unknown` and mapped field-by-field; optional
// fields are dropped rather than set to `undefined` (exactOptionalPropertyTypes)
// and missing data fails to a safe empty state instead of throwing.
// Note: `Record<string, unknown>` access uses bracket notation because the
// project forbids property access on index signatures.
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function asString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value) ?? "";
}

function optionalString(value: unknown): string | undefined {
  const s = asString(value);
  return s === "" ? undefined : s;
}

function optionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const s = asString(value);
  if (s === "") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/** Coerce a value to an address; missing values become an empty address. */
export function asAddress(value: unknown): Address {
  return asString(value) as Address;
}

function addressValue(value: unknown): string {
  if (isRecord(value)) {
    const nested = asString(value["address"] ?? value["token"] ?? value["asset"] ?? value["id"]);
    if (nested !== "") return nested;
  }
  return asString(value);
}

function parseSide(value: unknown): "long" | "short" {
  const s = asString(value).toLowerCase();
  if (s === "sell" || s === "short") return "short";
  return "long";
}

export function parseMarket(raw: unknown): PerpMarket | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw["id"] ?? raw["marketId"] ?? raw["symbol"] ?? raw["market"]);
  if (id === "") return null;
  const statusRaw = asString(raw["status"]);
  const status: PerpMarket["status"] =
    statusRaw === "trading" || statusRaw === "active" || statusRaw === "open" || statusRaw === "online"
      ? "trading"
      : statusRaw === "delisted"
        ? "delisted"
        : "halted";
  const indexPrice = optionalString(raw["indexPrice"] ?? raw["index_price"] ?? raw["index"]);
  const fundingRatePerHour = optionalString(raw["fundingRatePerHour"] ?? raw["funding_rate"] ?? raw["fundingRate"]);
  const openInterest = optionalString(raw["openInterest"] ?? raw["open_interest"] ?? raw["oi"]);
  const maxLeverage = optionalNumber(raw["maxLeverage"] ?? raw["max_leverage"] ?? raw["leverage"]);
  const minOrderSize = optionalString(raw["minOrderSize"] ?? raw["min_order_size"] ?? raw["minSize"]);
  const market: PerpMarket = {
    id,
    name: asString(raw["name"] ?? raw["symbol"] ?? id),
    baseToken: addressValue(raw["baseToken"] ?? raw["base"] ?? raw["baseAsset"]) as Address,
    quoteToken: addressValue(raw["quoteToken"] ?? raw["quote"] ?? raw["quoteAsset"]) as Address,
    markPrice: asString(raw["markPrice"] ?? raw["mark_price"] ?? raw["price"]),
    status,
  };
  if (indexPrice !== undefined) market.indexPrice = indexPrice;
  if (fundingRatePerHour !== undefined) market.fundingRatePerHour = fundingRatePerHour;
  if (openInterest !== undefined) market.openInterest = openInterest;
  if (maxLeverage !== undefined) market.maxLeverage = maxLeverage;
  if (minOrderSize !== undefined) market.minOrderSize = minOrderSize;
  return market;
}

export function parseMarketList(raw: unknown): PerpMarket[] {
  if (isArray(raw)) {
    const markets: PerpMarket[] = [];
    for (const entry of raw) {
      const market = parseMarket(entry);
      if (market !== null) markets.push(market);
    }
    return markets;
  }
  if (isRecord(raw)) {
    const list = raw["markets"] ?? raw["data"];
    if (isArray(list)) return parseMarketList(list);
    const single = parseMarket(raw);
    return single === null ? [] : [single];
  }
  return [];
}

function parseOrderBookLevels(raw: unknown): PerpOrderBookLevel[] {
  if (!isArray(raw)) return [];
  const levels: PerpOrderBookLevel[] = [];
  for (const entry of raw) {
    if (!isArray(entry)) continue;
    const price: unknown = entry[0];
    const size: unknown = entry[1];
    levels.push({ price: asString(price), size: asString(size) });
  }
  return levels;
}

export function parseOrderBook(raw: unknown): PerpOrderBookLevel[] {
  if (!isRecord(raw)) return [];
  const bids = parseOrderBookLevels(raw["bids"]);
  const asks = parseOrderBookLevels(raw["asks"]);
  return [...bids, ...asks];
}

function parseMargin(raw: unknown): PerpMargin {
  if (!isRecord(raw)) return { collateralToken: zeroAddress, balance: "0", available: "0" };
  const balance = asString(raw["balance"] ?? raw["marginBalance"] ?? raw["equity"]);
  const available = asString(raw["available"] ?? raw["availableMargin"] ?? raw["freeMargin"]);
  const collateral = addressValue(raw["collateralToken"] ?? raw["collateral"] ?? raw["token"]);
  return {
    collateralToken: (collateral === "" ? zeroAddress : collateral) as Address,
    balance: balance === "" ? "0" : balance,
    available: available === "" ? "0" : available,
  };
}

function parsePosition(raw: unknown): PerpPosition | null {
  if (!isRecord(raw)) return null;
  const marketId = asString(raw["marketId"] ?? raw["market"] ?? raw["symbol"]);
  const size = asString(raw["size"] ?? raw["positionSize"] ?? raw["quantity"]);
  if (marketId === "" && size === "") return null;
  const entryPrice = asString(raw["entryPrice"] ?? raw["entry_price"] ?? raw["avgEntryPrice"]);
  const markPrice = asString(raw["markPrice"] ?? raw["mark_price"]);
  const liquidationPrice = optionalString(raw["liquidationPrice"] ?? raw["liquidation_price"]);
  const position: PerpPosition = {
    marketId,
    size,
    entryPrice,
    markPrice: markPrice === "" ? (entryPrice === "" ? "0" : entryPrice) : markPrice,
    unrealizedPnl: asString(raw["unrealizedPnl"] ?? raw["unrealized_pnl"] ?? raw["pnl"] ?? raw["unrealizedProfit"]),
    margin: asString(raw["margin"] ?? raw["positionMargin"] ?? raw["initialMargin"]),
    leverage: optionalNumber(raw["leverage"] ?? raw["maxLeverage"]) ?? 1,
  };
  if (liquidationPrice !== undefined) position.liquidationPrice = liquidationPrice;
  return position;
}

function parsePositionList(raw: unknown): PerpPosition[] {
  let list: unknown[] | undefined;
  if (isArray(raw)) {
    list = raw;
  } else if (isRecord(raw)) {
    const nested = raw["positions"];
    list = isArray(nested) ? nested : undefined;
  }
  if (list === undefined) return [];
  const positions: PerpPosition[] = [];
  for (const entry of list) {
    const position = parsePosition(entry);
    if (position !== null) positions.push(position);
  }
  return positions;
}

function parseAccountOrder(raw: unknown): PerpAccountState["orders"][number] | null {
  if (!isRecord(raw)) return null;
  const orderId = asString(raw["orderId"] ?? raw["id"] ?? raw["order_id"]);
  if (orderId === "") return null;
  const price = optionalString(raw["price"] ?? raw["limitPrice"]);
  const order: PerpAccountState["orders"][number] = {
    orderId,
    marketId: asString(raw["marketId"] ?? raw["market"] ?? raw["symbol"]),
    side: parseSide(raw["side"]),
    size: asString(raw["size"] ?? raw["quantity"] ?? raw["amount"]),
    status: asString(raw["status"] ?? "unknown"),
  };
  if (price !== undefined) order.price = price;
  return order;
}

function parseOrderList(raw: unknown): PerpAccountState["orders"] {
  if (!isArray(raw)) return [];
  const orders: PerpAccountState["orders"] = [];
  for (const entry of raw) {
    const order = parseAccountOrder(entry);
    if (order !== null) orders.push(order);
  }
  return orders;
}

/** Map an account/subaccount payload; missing data fails to an empty state. */
export function parseAccountState(raw: unknown): PerpAccountState {
  if (!isRecord(raw)) {
    return { margin: parseMargin(undefined), positions: [], orders: [] };
  }
  const marginSource: unknown = raw["margin"] ?? raw["account"] ?? raw;
  return {
    margin: parseMargin(marginSource),
    positions: parsePositionList(raw["positions"]),
    orders: parseOrderList(raw["orders"]),
  };
}

/** Map an order-status payload; unparseable status becomes "unknown". */
export function parseExecutionState(raw: unknown): PerpExecutionState {
  if (!isRecord(raw)) return { status: "unknown" };
  const statusRaw = asString(raw["status"])
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const status: PerpExecutionState["status"] =
    statusRaw === "open" || statusRaw === "pending" || statusRaw === "new" || statusRaw === "working"
      ? "open"
      : statusRaw === "filled" || statusRaw === "executed" || statusRaw === "complete"
        ? "filled"
        : statusRaw === "partially_filled" || statusRaw === "partial"
          ? "partially_filled"
          : statusRaw === "cancelled" || statusRaw === "canceled"
            ? "cancelled"
            : statusRaw === "expired"
              ? "expired"
              : "unknown";
  const orderId = optionalString(raw["orderId"] ?? raw["id"] ?? raw["order_id"]);
  const fillPrice = optionalString(raw["fillPrice"] ?? raw["avgFillPrice"] ?? raw["averagePrice"] ?? raw["executedPrice"]);
  const filledSize = optionalString(raw["filledSize"] ?? raw["filledQuantity"] ?? raw["executedQuantity"]);
  const state: PerpExecutionState = { status };
  if (orderId !== undefined) state.orderId = orderId;
  if (fillPrice !== undefined) state.fillPrice = fillPrice;
  if (filledSize !== undefined) state.filledSize = filledSize;
  return state;
}

export function parseFills(raw: unknown): PerpFill[] {
  let list: unknown[] | undefined;
  if (isArray(raw)) {
    list = raw;
  } else if (isRecord(raw)) {
    const nested = raw["fills"];
    list = isArray(nested) ? nested : undefined;
  }
  if (list === undefined) return [];
  const fills: PerpFill[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    fills.push({
      orderId: asString(entry["orderId"] ?? entry["order_id"]),
      marketId: asString(entry["marketId"] ?? entry["market"] ?? entry["symbol"]),
      side: parseSide(entry["side"]),
      size: asString(entry["size"] ?? entry["quantity"] ?? entry["amount"]),
      price: asString(entry["price"] ?? entry["fillPrice"] ?? entry["executedPrice"]),
      fee: asString(entry["fee"] ?? entry["fees"] ?? entry["takerFee"]),
      filledAt: asString(entry["filledAt"] ?? entry["filled_at"] ?? entry["timestamp"] ?? entry["time"]),
    });
  }
  return fills;
}
