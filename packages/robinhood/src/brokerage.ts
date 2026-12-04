import { Decimal } from "decimal.js";
import { z } from "zod";
import { policies, type ReadMode } from "@robinhood-agent/cache";
import { McpError } from "@robinhood-agent/mcp";
import { ValidationFailed } from "@robinhood-agent/shared";
import { type BrokerReadGroup, fencedBrokerMutation, withBrokerRead } from "./broker-read-context.js";
import { createRobinhoodMcpSession, type RobinhoodMcpSession } from "./mcp-client.js";
import { scannerFilterIssue } from "./scanner-filters.js";
import {
  CandleSchema,
  OhlcvPointSchema,
  ScanResultSchema,
  ScannerFilterSpecSchema,
  ScanSchema,
  WatchlistItemSchema,
  WatchlistSchema,
  type OhlcvPoint,
  type ScanFilter,
} from "./schemas.js";

const accountSchema = z
  .object({
    account_number: z.string().min(1),
    rhs_account_number: z.string().optional(),
    type: z.string().optional(),
    brokerage_account_type: z.string().optional(),
    nickname: z.string().optional(),
    is_default: z.boolean().optional(),
    agentic_allowed: z.boolean().default(false),
  })
  .passthrough();

const portfolioDataSchema = z
  .object({
    total_value: z.string(),
    equity_value: z.string().optional(),
    options_value: z.string().optional(),
    crypto_value: z.string().optional(),
    cash: z.string().optional(),
    currency: z.string().trim().regex(/^[A-Za-z]{3}$/).toUpperCase().optional(),
    buying_power: z.union([
      z.string(),
      z
        .object({
          buying_power: z.string(),
          unleveraged_buying_power: z.string().optional(),
          display_currency: z.string().optional(),
        })
        .passthrough(),
    ]),
  })
  .passthrough();

const positionSchema = z
  .object({
    symbol: z.string(),
    quantity: z.string(),
    average_buy_price: z.string().nullish(),
    shares_available_for_sells: z.string().nullish(),
    intraday_quantity: z.string().nullish(),
    type: z.string().nullish(),
  })
  .passthrough();

const quoteSchema = z
  .object({
    symbol: z.string(),
    last_trade_price: z.string().nullish(),
    last_non_reg_trade_price: z.string().nullish(),
    previous_close: z.string().nullish(),
    bid_price: z.string().nullish(),
    ask_price: z.string().nullish(),
    high: z.string().nullish(),
    low: z.string().nullish(),
    updated_at: z.string().nullish(),
  })
  .passthrough();

const orderSchema = z
  .object({
    id: z.string(),
    symbol: z.string(),
    side: z.string(),
    type: z.string(),
    state: z.string(),
    quantity: z.string().nullish(),
    dollar_based_amount: z.union([z.string(), z.record(z.string(), z.unknown())]).nullish(),
    cumulative_quantity: z.string().nullish(),
    price: z.string().nullish(),
    average_price: z.string().nullish(),
    created_at: z.string().nullish(),
    last_transaction_at: z.string().nullish(),
    placed_agent: z.unknown().optional(),
    ref_id: z.string().nullish(),
  })
  .passthrough();

const taxLotSchema = z
  .object({
    id: z.string(),
    quantity: z.string().nullish(),
    price: z.string().nullish(),
    acquisition_date: z.string().nullish(),
    disposition_date: z.string().nullish(),
  })
  .passthrough();

export type EquityTaxLot = z.infer<typeof taxLotSchema>;

const optionQuoteSchema = z
  .object({
    symbol: z.string(),
    bid_price: z.string().nullish(),
    ask_price: z.string().nullish(),
    mark_price: z.string().nullish(),
    last_trade_price: z.string().nullish(),
    updated_at: z.string().nullish(),
  })
  .passthrough();

const cryptoQuoteSchema = z
  .object({
    id: z.string(),
    bid_price: z.string().nullish(),
    ask_price: z.string().nullish(),
    mark_price: z.string().nullish(),
    last_trade_price: z.string().nullish(),
    updated_at: z.string().nullish(),
  })
  .passthrough();

function dataObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object") throw new Error("Robinhood MCP returned a non-object result");
  const record = raw as Record<string, unknown>;
  const data = record["data"];
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : record;
}

function arrayField(raw: unknown, key: string): unknown[] {
  const data = dataObject(raw);
  const value = data[key];
  if (!Array.isArray(value)) throw new Error(`Robinhood MCP response is missing data.${key}`);
  return value;
}

function buyingPower(data: z.infer<typeof portfolioDataSchema>): string {
  return typeof data["buying_power"] === "string"
    ? data["buying_power"]
    : ((data["buying_power"] as Record<string, unknown>)["buying_power"] as string);
}

function accountLast4(accountNumber: string): string {
  return accountNumber.slice(-4).padStart(4, "•");
}

type AgenticAccount = z.infer<typeof accountSchema>;
type RobinhoodOrder = z.infer<typeof orderSchema>;

async function accounts(group: BrokerReadGroup): Promise<AgenticAccount[]> {
  return group.read("get_accounts", {}, policies.brokerAccounts, z.array(accountSchema), async signal =>
    z.array(accountSchema).parse(arrayField(await group.call("get_accounts", {}, signal), "accounts")));
}
async function agenticAccount(group: BrokerReadGroup): Promise<AgenticAccount> {
  const eligible = (await accounts(group)).filter(account => account.agentic_allowed);
  if (eligible.length === 0) throw new Error("No Robinhood account authorized for agentic order placement was found");
  if (eligible.length > 1) throw new Error("Multiple Agentic accounts were returned; explicit account selection is required before trading");
  return eligible[0]!;
}
/** Safety callers default to strict; display assembly explicitly chooses its mode. */
export async function getAgenticAccount(userId: string, session?: RobinhoodMcpSession, mode: ReadMode = "strict"): Promise<AgenticAccount> {
  return withBrokerRead(userId, ["get_accounts"], session, mode, agenticAccount);
}
async function equityPositions(group: BrokerReadGroup, account: AgenticAccount) {
  const args = { account_number: account.account_number };
  return group.read("get_equity_positions", args, policies.brokerPositions, z.array(positionSchema), async signal =>
    z.array(positionSchema).parse(arrayField(await group.call("get_equity_positions", args, signal), "positions")), account.account_number);
}

function normalizeEquitySymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

// Per-symbol flights/leases own only missing symbols. The short batching turn
// collects independently claimed misses without holding one lease while waiting for another.
async function equityQuotes(group: BrokerReadGroup, symbols: string[]) {
  const normalized = [...new Set(symbols.map(normalizeEquitySymbol).filter(Boolean))];
  if (normalized.length > 2048) throw new Error("Too many equity symbols");
  const pending: Array<{ symbol: string; signal: AbortSignal; resolve: (value: z.infer<typeof quoteSchema>) => void; reject: (error: unknown) => void }> = [];
  let scheduled = false;
  const flush = async () => {
    scheduled = false;
    const entries = pending.splice(0, 20);
    if (pending.length) { scheduled = true; setTimeout(() => { void flush(); }, 0); }
    if (!entries.length) return;
    const controller = new AbortController();
    const update = () => { if (entries.every(entry => entry.signal.aborted)) controller.abort(new Error("Quote subscribers left")); };
    entries.forEach(entry => entry.signal.addEventListener("abort", update));
    try {
      update();
      const raw = await group.call("get_equity_quotes", { symbols: entries.map(entry => entry.symbol) }, controller.signal);
      const returned = new Map<string, z.infer<typeof quoteSchema>>();
      for (const pair of arrayField(raw, "results")) {
        if (pair === null) continue;
        const nested = pair && typeof pair === "object" ? (pair as Record<string, unknown>)["quote"] : undefined;
        if (nested === null) continue;
        const quote = quoteSchema.parse(nested ?? pair);
        const symbol = normalizeEquitySymbol(quote.symbol);
        if (!entries.some(entry => entry.symbol === symbol) || returned.has(symbol)) throw new Error("Robinhood returned duplicate or unexpected quote symbols");
        quote.symbol = symbol;
        returned.set(symbol, quote);
      }
      for (const entry of entries) {
        const quote = returned.get(entry.symbol);
        if (quote) entry.resolve(quote); else entry.reject(new Error(`Robinhood quote unavailable for ${entry.symbol}`));
      }
    } catch (error) { entries.forEach(entry => entry.reject(error)); }
    finally { entries.forEach(entry => entry.signal.removeEventListener("abort", update)); }
  };
  const results: PromiseSettledResult<z.infer<typeof quoteSchema>>[] = [];
  for (let offset = 0; offset < normalized.length; offset += 128) {
  results.push(...await Promise.allSettled(normalized.slice(offset, offset + 128).map(symbol => group.read("get_equity_quotes", { symbols: [symbol] }, policies.brokerQuote, quoteSchema, signal => new Promise((resolve, reject) => {
    pending.push({ symbol, signal, resolve, reject });
    if (!scheduled) { scheduled = true; setTimeout(() => { void flush(); }, 0); }
  })))));
  }
  return { quotes: results.flatMap(result => result.status === "fulfilled" ? [result.value] : []), missingSymbols: normalized.filter((_, index) => results[index]?.status === "rejected") };
}

const marketTimestampSchema = z.iso.datetime({ offset: true });

function optionalDecimal(value: string | null | undefined): Decimal | null {
  const text = value?.trim();
  if (!text) return null;
  let price: Decimal;
  try {
    price = new Decimal(text);
  } catch {
    // Malformed optional provider amounts are not observed values.
    return null;
  }
  return price.isFinite() ? price : null;
}

function quotePrice(value: string | null | undefined): Decimal | null {
  const amount = optionalDecimal(value);
  return amount?.gt(0) ? amount : null;
}

function requiredPortfolioAmount(value: string): Decimal {
  const amount = optionalDecimal(value);
  if (!amount) throw new McpError("mcp_server_unavailable", { status: 502, detail: "Robinhood returned an invalid portfolio amount" });
  return amount;
}

export interface PortfolioPositionSnapshot {
  symbol: string;
  quantity: string;
  sharesAvailableForSells: string;
  averageBuyPrice: string | null;
  lastPrice: string | null;
  previousClose: string | null;
  marketValue: string | null;
  costBasis: string | null;
  unrealizedPnl: string | null;
  dayPnl: string | null;
  quoteAsOf: string | null;
}

export interface PortfolioSnapshot {
  account: { last4: string; nickname: string | null; type: string | null; agenticAllowed: boolean };
  totalValue: string;
  buyingPower: string;
  cash: string | null;
  currency: string;
  allocation: { equities: string | null; options: string | null; crypto: string | null; cash: string | null };
  positions: PortfolioPositionSnapshot[];
  asOf: string;
  assembledAt: string;
  freshUntil: string;
  readRevision: string;
  connectionId: string;
  partial: boolean;
  missingQuoteSymbols: string[];
}

export interface EquityHistoricals {
  symbol: string;
  points: OhlcvPoint[];
  /** Start of the latest candle, not the time when this series was fetched. */
  asOf: string | null;
  effectiveStart: string;
  effectiveEnd: string | null;
  observedAt: string;
  freshUntil: string;
  readRevision: string;
}

export async function getPortfolioSnapshot(userId: string, mode: ReadMode | "refresh" = "normal", session?: RobinhoodMcpSession): Promise<PortfolioSnapshot> {
  return withBrokerRead(userId, ["get_accounts", "get_portfolio", "get_equity_positions", "get_equity_quotes"], session, mode, async group => {
      const account = await agenticAccount(group);
      const args = { account_number: account.account_number };
      const [portfolio, positions] = await Promise.all([
        group.read("get_portfolio", args, policies.brokerPortfolio, portfolioDataSchema, async signal => portfolioDataSchema.parse(dataObject(await group.call("get_portfolio", args, signal))), account.account_number),
        equityPositions(group, account),
      ]);
      const totalValue = requiredPortfolioAmount(portfolio.total_value);
      const availableBuyingPower = requiredPortfolioAmount(buyingPower(portfolio));
      const symbols = positions.map(position => normalizeEquitySymbol(position.symbol));
      const { quotes } = await equityQuotes(group, symbols);
      const quotesBySymbol = new Map(quotes.map(quote => [quote.symbol, quote]));
      const missingQuoteSymbols = new Set<string>();
      const normalizedPositions = positions.map((position, index) => {
        const symbol = symbols[index]!;
        const quote = quotesBySymbol.get(symbol);
        const quantity = requiredPortfolioAmount(position.quantity);
        const marketPrice = quotePrice(quote?.last_trade_price) ?? quotePrice(quote?.last_non_reg_trade_price);
        const previousClose = quotePrice(quote?.previous_close);
        const timestamp = marketPrice && marketTimestampSchema.safeParse(quote?.updated_at);
        if (!marketPrice) missingQuoteSymbols.add(symbol);
        const averageBuyPrice = optionalDecimal(position.average_buy_price);
        const marketValue = marketPrice ? quantity.mul(marketPrice) : null;
        const costBasis = averageBuyPrice ? quantity.mul(averageBuyPrice) : null;
        const unrealizedPnl = marketValue && costBasis ? marketValue.minus(costBasis) : null;
        const dayPnl = marketPrice && previousClose ? quantity.mul(marketPrice.minus(previousClose)) : null;
        return {
          symbol,
          quantity: quantity.toFixed(),
          sharesAvailableForSells: position.shares_available_for_sells ?? position.quantity,
          averageBuyPrice: averageBuyPrice?.toFixed() ?? null,
          lastPrice: marketPrice?.toFixed() ?? null,
          previousClose: previousClose?.toFixed() ?? null,
          marketValue: marketValue?.toFixed() ?? null,
          costBasis: costBasis?.toFixed() ?? null,
          unrealizedPnl: unrealizedPnl?.toFixed() ?? null,
          dayPnl: dayPnl?.toFixed() ?? null,
          quoteAsOf: timestamp && timestamp.success ? new Date(timestamp.data).toISOString() : null,
        };
      });
      const cash = optionalDecimal(portfolio.cash)?.toFixed() ?? null;

      return {
        account: {
          last4: accountLast4(account.account_number),
          nickname: account.nickname ?? null,
          type: account.type ?? account.brokerage_account_type ?? null,
          agenticAllowed: account.agentic_allowed,
        },
        totalValue: totalValue.toFixed(),
        buyingPower: availableBuyingPower.toFixed(),
        cash,
        currency: portfolio.currency ?? "USD",
        allocation: {
          equities: optionalDecimal(portfolio.equity_value)?.toFixed() ?? null,
          options: optionalDecimal(portfolio.options_value)?.toFixed() ?? null,
          crypto: optionalDecimal(portfolio.crypto_value)?.toFixed() ?? null,
          cash,
        },
        positions: normalizedPositions,
        asOf: new Date(Math.min(...group.observations.map(value => Date.parse(value.originObservedAt)))).toISOString(),
        assembledAt: new Date().toISOString(),
        freshUntil: new Date(Math.min(...group.observations.map(value => Date.parse(value.freshUntil)))).toISOString(),
        readRevision: group.context.revision,
        connectionId: group.context.connectionId,
        partial: missingQuoteSymbols.size > 0,
        missingQuoteSymbols: [...missingQuoteSymbols],
      };
  });
}

export async function getEquityPositions(userId: string, session?: RobinhoodMcpSession, mode: ReadMode = "normal") {
  return withBrokerRead(userId, ["get_accounts", "get_equity_positions"], session, mode, async group => equityPositions(group, await agenticAccount(group)));
}
export async function getEquityQuotes(userId: string, symbols: string[], session?: RobinhoodMcpSession, mode: ReadMode = "normal") {
  return withBrokerRead(userId, ["get_equity_quotes"], session, mode, async group => {
    const result = await equityQuotes(group, symbols);
    if (result.missingSymbols.length) throw new Error(`Robinhood quotes unavailable for ${result.missingSymbols.join(", ")}`);
    return result.quotes;
  });
}
export async function getEquityTaxLots(userId: string, symbol: string, session?: RobinhoodMcpSession, mode: ReadMode = "normal") {
  return withBrokerRead(userId, ["get_accounts", "get_equity_tax_lots"], session, mode, async group => {
    const account = await agenticAccount(group);
    const args = { account_number: account.account_number, symbol: normalizeEquitySymbol(symbol) };
    return group.read("get_equity_tax_lots", args, policies.brokerTaxLots, z.array(taxLotSchema), async signal => z.array(taxLotSchema).parse(arrayField(await group.call("get_equity_tax_lots", args, signal), "tax_lots")), account.account_number);
  });
}
export async function getEquityHistoricals(userId: string, input: { symbol: string; startTime: string; endTime?: string; interval?: string; bounds?: string }, session?: RobinhoodMcpSession): Promise<EquityHistoricals> {
  const symbol = normalizeEquitySymbol(input.symbol);
  const args = { symbols: [symbol], start_time: input.startTime, ...(input.endTime ? { end_time: input.endTime } : {}), interval: input.interval ?? "day", bounds: input.bounds ?? "regular" };
  return withBrokerRead(userId, ["get_equity_historicals"], session, "normal", async group => {
    const value = await group.read("get_equity_historicals", args, policies.brokerHistory, z.object({ symbol: z.literal(symbol), points: z.array(OhlcvPointSchema) }), async signal => {
      const value = normalizeHistoricals(await group.call("get_equity_historicals", args, signal));
      if (value.symbol !== symbol) throw new Error("Robinhood historical symbol mismatch");
      return value;
    });
    const observation = group.observations[0]!;
    const latest = value.points.at(-1);
    return { ...value, asOf: latest ? new Date(latest.time * 1000).toISOString() : null, effectiveStart: input.startTime, effectiveEnd: input.endTime ?? null, observedAt: observation.originObservedAt, freshUntil: observation.freshUntil, readRevision: group.context.revision };
  });
}

/**
 * Normalize equity historicals into ascending unique OHLCV points (§10.7,
 * §18.1). Candle timestamps are converted to epoch seconds for Lightweight
 * Charts.
 */
function normalizeHistoricals(raw: unknown): { symbol: string; points: OhlcvPoint[] } {
  const data = dataObject(raw);
  const results = z.array(z.record(z.string(), z.unknown())).length(1).parse(data["results"]);
  const first = results[0];
  const symbol = normalizeEquitySymbol(z.string().parse(first?.["symbol"]));
  const candles = Array.isArray(first?.["historicals"])
    ? z.array(CandleSchema).parse(first["historicals"])
    : Array.isArray(data["historicals"])
      ? z.array(CandleSchema).parse(data["historicals"])
      : z.array(CandleSchema).parse(undefined);
  const byTime = new Map<number, OhlcvPoint>();
  for (const candle of candles) {
    const time = Math.floor(Date.parse(marketTimestampSchema.parse(candle.begins_at)) / 1000);
    const point = OhlcvPointSchema.parse({
      time,
      open: historicalNumber(candle.open_price),
      high: historicalNumber(candle.high_price),
      low: historicalNumber(candle.low_price),
      close: historicalNumber(candle.close_price),
      volume: candle.volume === undefined ? 0 : historicalNumber(candle.volume),
    });
    const existing = byTime.get(time);
    if (!existing) byTime.set(time, point);
    else if (existing.open !== point.open || existing.high !== point.high || existing.low !== point.low ||
             existing.close !== point.close || existing.volume !== point.volume) {
      throw new Error("Robinhood returned conflicting candles at the same timestamp");
    }
  }
  return { symbol, points: [...byTime.values()].sort((a, b) => a.time - b.time) };
}

function historicalNumber(value: string): number {
  // Number("") is zero, which would turn a missing price into a fake candle.
  return value.trim() === "" ? Number.NaN : Number(value);
}

export async function getEquityOrders(
  userId: string,
  input: { symbol?: string; state?: string } = {},
  session?: RobinhoodMcpSession,
): Promise<RobinhoodOrder[]> {
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const account = await getAgenticAccount(userId, ownedSession);
    const raw = await ownedSession.callReadTool("get_equity_orders", {
      account_number: account.account_number,
      ...(input.symbol ? { symbol: input.symbol.toUpperCase() } : {}),
      ...(input.state ? { state: input.state } : {}),
    });
    return z.array(orderSchema).parse(arrayField(raw, "orders"));
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function getOptionQuotes(userId: string, optionSymbols: string[], session?: RobinhoodMcpSession) {
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const raw = await ownedSession.callReadTool("get_option_quotes", { option_symbols: optionSymbols.slice(0, 50) });
    return arrayField(raw, "results").flatMap((pair) => {
      if (!pair || typeof pair !== "object") return [];
      const record = pair as Record<string, unknown>;
      const parsed = optionQuoteSchema.safeParse(record["quote"] ?? pair);
      return parsed.success ? [parsed.data] : [];
    });
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function getOptionPositions(userId: string, session?: RobinhoodMcpSession, mode: ReadMode = "normal") {
  return withBrokerRead(userId, ["get_accounts", "get_option_positions"], session, mode, async group => {
    const account = await agenticAccount(group);
    const args = { account_number: account.account_number };
    return group.read("get_option_positions", args, policies.brokerPositions, z.array(z.record(z.string(), z.json())), async signal => z.array(z.record(z.string(), z.json())).parse(arrayField(await group.call("get_option_positions", args, signal), "positions")), account.account_number);
  });
}

export async function getOptionOrders(
  userId: string,
  input: { symbol?: string; state?: string } = {},
  session?: RobinhoodMcpSession,
) {
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const account = await getAgenticAccount(userId, ownedSession);
    const raw = await ownedSession.callReadTool("get_option_orders", {
      account_number: account.account_number,
      ...(input.symbol ? { symbol: input.symbol.toUpperCase() } : {}),
      ...(input.state ? { state: input.state } : {}),
    });
    return arrayField(raw, "orders")
      .map((item) => (orderSchema.safeParse(item).success ? orderSchema.parse(item) : null))
      .filter((item): item is RobinhoodOrder => item !== null);
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function getCryptoQuotes(userId: string, currencyPairIds: string[], session?: RobinhoodMcpSession) {
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const raw = await ownedSession.callReadTool("get_crypto_quotes", {
      currency_pair_ids: currencyPairIds.slice(0, 50),
    });
    return arrayField(raw, "results").flatMap((pair) => {
      if (!pair || typeof pair !== "object") return [];
      const parsed = cryptoQuoteSchema.safeParse(pair);
      return parsed.success ? [parsed.data] : [];
    });
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function getCryptoPositions(userId: string, session?: RobinhoodMcpSession, mode: ReadMode = "normal") {
  return withBrokerRead(userId, ["get_accounts", "get_crypto_positions"], session, mode, async group => {
    const account = await agenticAccount(group);
    const args = { account_number: account.account_number };
    return group.read("get_crypto_positions", args, policies.brokerPositions, z.array(z.record(z.string(), z.json())), async signal => z.array(z.record(z.string(), z.json())).parse(arrayField(await group.call("get_crypto_positions", args, signal), "positions")), account.account_number);
  });
}

export async function getCryptoOrders(
  userId: string,
  input: { symbol?: string; state?: string } = {},
  session?: RobinhoodMcpSession,
) {
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const account = await getAgenticAccount(userId, ownedSession);
    const raw = await ownedSession.callReadTool("get_crypto_orders", {
      account_number: account.account_number,
      ...(input.symbol ? { symbol: input.symbol.toUpperCase() } : {}),
      ...(input.state ? { state: input.state } : {}),
    });
    return arrayField(raw, "orders")
      .map((item) => (orderSchema.safeParse(item).success ? orderSchema.parse(item) : null))
      .filter((item): item is RobinhoodOrder => item !== null);
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

// ---------------------------------------------------------------------------
// Watchlists
// ---------------------------------------------------------------------------
function providerList<T extends z.ZodType>(schema: T) {
  return z.array(schema.nullable()).nullable().transform((rows) => rows?.filter((row) => row !== null) ?? []);
}

function workspaceData<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const envelope = raw && typeof raw === "object" && "data" in raw ? raw.data : raw;
  const result = schema.safeParse(envelope);
  if (!result.success) throw new McpError("mcp_server_unavailable", { status: 502, cause: result.error });
  return result.data;
}

async function withWorkspaceSession<T>(
  userId: string,
  session: RobinhoodMcpSession | undefined,
  call: (active: RobinhoodMcpSession) => Promise<T>,
): Promise<T> {
  if (session) return call(session);
  const owned = await createRobinhoodMcpSession(userId);
  try {
    return await call(owned);
  } finally {
    await owned.client.close();
  }
}

const optionalStrings = z.array(z.string()).nullish().transform((values) => values ?? []);
const providerWatchlist = z.object({
  id: z.string().min(1),
  display_name: z.string().min(1),
  owner_type: z.string().min(1),
  allowed_object_types: optionalStrings,
}).transform(({ id, display_name, owner_type, allowed_object_types }) => ({
  id, name: display_name, ownerType: owner_type, allowedObjectTypes: allowed_object_types,
}));
const watchlistsResponse = z.object({ watchlists: providerList(providerWatchlist) });
const watchlistResponse = z.object({ watchlist: providerWatchlist });
const watchlistItemsResponse = z.object({
  items: providerList(z.object({
    object_id: z.string().min(1),
    object_type: z.string().min(1),
    symbol: z.string().optional(),
  }).transform(({ object_id, object_type, symbol }) => {
    const ticker = symbol?.trim().toUpperCase() ?? "";
    return {
      key: object_type === "instrument" && ticker ? ticker : `${object_type}:${object_id}`,
      symbol: ticker,
      type: object_type,
    };
  })),
});
const watchlistMutationResponse = z.object({ status: z.literal("ok") });

export async function getWatchlists(userId: string, session?: RobinhoodMcpSession) {
  return withBrokerRead(userId, ["get_watchlists"], session, "normal", (group) =>
    group.read("get_watchlists", {}, policies.watchlists, z.array(WatchlistSchema), async (signal) =>
      workspaceData(watchlistsResponse, await group.call("get_watchlists", {}, signal)).watchlists));
}

export async function getWatchlistItems(
  userId: string,
  watchlistId: string,
  session?: RobinhoodMcpSession,
  mode: ReadMode = "normal",
) {
  const args = { list_id: watchlistId };
  return withBrokerRead(userId, ["get_watchlist_items"], session, mode, (group) =>
    group.read("get_watchlist_items", args, policies.watchlistItems, z.array(WatchlistItemSchema), async (signal) =>
      workspaceData(watchlistItemsResponse, await group.call("get_watchlist_items", args, signal)).items));
}

export async function createWatchlist(userId: string, name: string, session?: RobinhoodMcpSession) {
  return withWorkspaceSession(userId, session, async (active) =>
    workspaceData(watchlistResponse, await fencedBrokerMutation(active, "create_watchlist", "createWatchlist", {
      display_name: name,
    })).watchlist);
}

export async function addToWatchlist(
  userId: string,
  input: { watchlistId: string; symbol: string },
  session?: RobinhoodMcpSession,
) {
  await withWorkspaceSession(userId, session, async (active) =>
    workspaceData(watchlistMutationResponse, await fencedBrokerMutation(active, "add_to_watchlist", "addToWatchlist", {
      list_id: input.watchlistId,
      symbols: [input.symbol.toUpperCase()],
    })));
}

export async function removeFromWatchlist(
  userId: string,
  input: { watchlistId: string; symbol: string },
  session?: RobinhoodMcpSession,
) {
  await withWorkspaceSession(userId, session, async (active) =>
    workspaceData(watchlistMutationResponse, await fencedBrokerMutation(active, "remove_from_watchlist", "removeFromWatchlist", {
      list_id: input.watchlistId,
      symbols: [input.symbol.toUpperCase()],
    })));
}

// ---------------------------------------------------------------------------
// Scans
// ---------------------------------------------------------------------------
const scansResponse = z.object({
  scans: providerList(z.object({
    scan_id: z.string().min(1),
    title: z.string().min(1),
  }).transform(({ scan_id, title }) => ({ id: scan_id, name: title }))),
});
const filterSpecsResponse = z.object({
  filter_specs: providerList(ScannerFilterSpecSchema.extend({
    supported_predicates: optionalStrings,
    supported_intervals: optionalStrings,
    supported_lengths: z.array(z.number().int()).nullish().transform((values) => values ?? []),
    supported_plots: optionalStrings,
    options: optionalStrings,
  })),
});
const scanResultResponse = z.object({ result: ScanResultSchema });
const createdScanResponse = z.object({ result: ScanResultSchema.pick({ scan_id: true, scan_title: true }) });

export async function getScans(userId: string, session?: RobinhoodMcpSession) {
  return withBrokerRead(userId, ["get_scans"], session, "normal", (group) =>
    group.read("get_scans", {}, policies.scans, z.array(ScanSchema), async (signal) =>
      workspaceData(scansResponse, await group.call("get_scans", {}, signal)).scans));
}

export async function getScannerFilterSpecs(userId: string, session?: RobinhoodMcpSession) {
  return withBrokerRead(userId, ["get_scanner_filter_specs"], session, "normal", (group) =>
    group.read("get_scanner_filter_specs", {}, policies.scannerFilters, z.array(ScannerFilterSpecSchema), async (signal) =>
      workspaceData(filterSpecsResponse, await group.call("get_scanner_filter_specs", {}, signal)).filter_specs));
}

export async function createScan(
  userId: string,
  input: { name: string; filters?: ScanFilter[] | undefined },
  session?: RobinhoodMcpSession,
) {
  const { filters } = input;
  if (filters?.length) {
    const specs = new Map((await getScannerFilterSpecs(userId, session)).map((spec) => [spec.filter_type, spec]));
    for (const filter of filters) {
      const issue = scannerFilterIssue(filter, specs.get(filter.filter_type));
      if (issue) throw new ValidationFailed(issue);
    }
  }

  return withWorkspaceSession(userId, session, async (active) => {
    const { result } = workspaceData(createdScanResponse, await fencedBrokerMutation(active, "create_scan", "createScan", {
      title: input.name,
      ...(filters?.length ? { filters } : {}),
    }));
    return { id: result.scan_id, name: result.scan_title };
  });
}

export async function runScan(userId: string, scanId: string, session?: RobinhoodMcpSession) {
  return withWorkspaceSession(userId, session, async (active) => {
    const { result } = workspaceData(scanResultResponse, await active.callReadTool("run_scan", { scan_id: scanId }));
    if (result.scan_id !== scanId) {
      throw new McpError("mcp_server_unavailable", { status: 502, detail: "Robinhood returned a different scan" });
    }
    return result;
  });
}
