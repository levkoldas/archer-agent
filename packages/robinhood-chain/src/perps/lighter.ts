/**
 * Lighter perpetuals adapter (§28). Robinhood Wallet exposes Lighter
 * perpetual futures on Robinhood Chain (4663): deposit USDG margin into
 * Lighter's margin contract, market/limit orders, leverage, hourly funding,
 * close, withdraw.
 *
 * Lighter's account/auth model: account index → subaccounts → per-account API
 * key slots, each key with its OWN nonce. Authenticated REST requests are
 * signed per request (nonce + method + path + body). The adapter NEVER stores
 * secret keys: an injected `signer` performs the HMAC and an injected
 * `keyResolver` maps (userId, wallet) → a key slot's secret reference.
 *
 * Execution is plan-oriented: orders/cancels/closes are `provider_authorization`
 * plans the wallet authorizes/signs, then the chain-service/worker relays via
 * the submission payload. Margin deposit/withdraw are EVM `transaction` plans
 * against the Lighter margin contract (address configured, never guessed).
 */
import { createLogger, type Logger } from "@robinhood-agent/logging";
import { getEnv } from "@robinhood-agent/config";
import { Decimal } from "decimal.js";
import { encodeFunctionData, type Address } from "viem";
import type { ExecutionPlan } from "@robinhood-agent/chain";
import {
  BasePerpsAdapter,
  asString,
  isArray,
  isRecord,
  parseAccountState,
  parseExecutionState,
  parseFills,
  parseMarket,
  parseMarketList,
  parseOrderBook,
  type LighterAccountRef,
  type PerpAccountState,
  type PerpApiKeyRecord,
  type PerpApiKeyRegistration,
  type PerpExecutionState,
  type PerpFill,
  type PerpMarket,
  type PerpOrderBookLevel,
  type PerpOrderInput,
  type PerpOrderQuote,
  type PerpsCapabilities,
  type PerpStreamHandles,
} from "./adapter.js";

const log: Logger = createLogger({ component: "lighter-perps" });

/** REST request timeout (8s) — an unreachable API fails closed, never hangs. */
const REQUEST_TIMEOUT_MS = 8000;
/** Provider-authorization plans expire 60s after construction. */
const AUTHORIZATION_TTL_MS = 60_000;

interface LighterConfig {
  chainId: 4663;
  apiBaseUrl: string;
  wsUrl?: string;
  /**
   * Lighter margin (vault) contract on Robinhood Chain. Required for margin
   * deposit/withdraw plans and NEVER guessed — configure from verified
   * metadata (`LIGHTER_API_URL` docs/registry).
   */
  marginContract?: Address;
  /** Execution account that must sign/own margin transactions. */
  sender?: Address;
  /**
   * Collateral token decimals (USDG) used to convert fractional margin
   * amounts to base units. Required only for fractional amounts.
   */
  marginTokenDecimals?: number;
  source: string;
  verifiedAt: Date;
}

interface LighterAdapterOptions {
  /** Deployment-verified overrides (margin contract, sender, decimals, ws). */
  config?: LighterConfig;
  /**
   * Signs the canonical request payload (nonce + method + path + body) with
   * the secret referenced by `keyRef`. Injected — the adapter never stores
   * secret keys. See `createHmacSigner` for a plain HMAC-SHA256 reference.
   */
  signer?: LighterSigner;
  /** Resolves a user/wallet's registered Lighter API-key slot. */
  keyResolver?: LighterKeyResolver;
}

type LighterSigner = (payload: string, keyRef: string) => Promise<string>;

type LighterKeyResolver = (userId: string, wallet: Address) => Promise<LighterKeyRef | null>;

interface LighterKeyRef {
  apiKeyIndex: number;
  publicKey: string;
  secretReference: string;
}

/** Per-key auth context: each API key has its OWN nonce. */
interface LighterAuthContext {
  apiKeyIndex: number;
  publicKey: string;
  privateKeyRef?: string;
  nonce: bigint;
}

interface LighterRequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  auth?: LighterAuthContext;
  body?: unknown;
  signed?: boolean;
}

function joinUrl(base: string, path: string): string {
  const trimmed = base.replace(/\/+$/, "");
  const joined = `${trimmed}${path.startsWith("/") ? path : `/${path}`}`;
  // Tolerate an operator that already set the base URL with an /api/v1 prefix.
  if (trimmed.endsWith("/api/v1") && path.startsWith("/api/v1/")) {
    return `${trimmed}${path.slice("/api/v1".length)}`;
  }
  return joined;
}

function toDecimal(value: string): Decimal {
  try {
    return new Decimal(value === "" ? "0" : value);
  } catch {
    return new Decimal(0);
  }
}

function multiplyDecimal(a: string, b: string): string {
  return toDecimal(a).mul(toDecimal(b)).toFixed();
}

function divideDecimal(a: string, b: string): string {
  const divisor = toDecimal(b);
  if (divisor.isZero()) return "0";
  return toDecimal(a).div(divisor).toFixed();
}

/** Convert a decimal token amount to base units; fractional amounts require decimals. */
function parseAmount(amount: string, decimals: number | undefined): bigint {
  if (!/^\d+(\.\d+)?$/.test(amount)) {
    throw new Error(`Invalid Lighter margin amount: "${amount}"`);
  }
  if (!amount.includes(".")) return BigInt(amount);
  if (decimals === undefined) {
    throw new Error(
      "Fractional margin amounts require LighterConfig.marginTokenDecimals (the collateral token's decimals); none is configured",
    );
  }
  const parts = amount.split(".");
  const whole = parts[0] ?? "";
  const frac = parts[1] ?? "";
  const fracPadded = (frac + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(`${whole}${fracPadded}`.replace(/^0+(?=\d)/, ""));
}

const LIGHTER_MARGIN_ABI = [
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

function parseAccountIndex(raw: unknown): number | null {
  if (isRecord(raw)) {
    if (typeof raw["accountIndex"] === "number") return raw["accountIndex"];
    if (typeof raw["id"] === "number") return raw["id"];
    const list = raw["accounts"];
    if (isArray(list)) {
      for (const entry of list) {
        if (isRecord(entry)) {
          if (typeof entry["accountIndex"] === "number") return entry["accountIndex"];
          if (typeof entry["id"] === "number") return entry["id"];
        }
      }
    }
  }
  if (isArray(raw)) {
    for (const entry of raw) {
      if (isRecord(entry)) {
        if (typeof entry["accountIndex"] === "number") return entry["accountIndex"];
        if (typeof entry["id"] === "number") return entry["id"];
      }
    }
  }
  return null;
}

function parseSubaccountIndex(raw: unknown): number | null {
  if (isRecord(raw)) {
    if (typeof raw["subaccountIndex"] === "number") return raw["subaccountIndex"];
    const list = raw["subaccounts"];
    if (isArray(list) && list.length > 0) {
      const first = list[0];
      if (first !== undefined && isRecord(first)) {
        if (typeof first["subaccountIndex"] === "number") return first["subaccountIndex"];
        if (typeof first["id"] === "number") return first["id"];
      }
    }
  }
  if (isArray(raw)) {
    for (const entry of raw) {
      if (isRecord(entry) && typeof entry["subaccountIndex"] === "number") return entry["subaccountIndex"];
    }
  }
  return null;
}

class LighterAdapter extends BasePerpsAdapter {
  override readonly provider = "lighter" as const;

  private readonly signer: LighterSigner | undefined;
  private readonly keyResolver: LighterKeyResolver | undefined;
  private ws: WebSocket | null = null;

  constructor(private readonly options: LighterAdapterOptions = {}) {
    super();
    this.signer = options.signer;
    this.keyResolver = options.keyResolver;
  }

  /**
   * Reads the effective endpoint configuration, throwing a "not configured"
   * error so unconfigured paths fail closed. Deployment-verified overrides
   * from the constructor config win over env where both exist.
   */
  private assertConfigured(): LighterConfig {
    const env = getEnv();
    const apiBaseUrl = this.options.config?.apiBaseUrl ?? env.LIGHTER_API_URL;
    if (apiBaseUrl === undefined) {
      throw new Error("Lighter is not configured: LIGHTER_API_URL or an adapter API endpoint is required");
    }
    const config: LighterConfig = {
      chainId: 4663,
      apiBaseUrl,
      source: this.options.config?.source ?? "operator",
      verifiedAt: this.options.config?.verifiedAt ?? new Date(),
    };
    const wsUrl = this.options.config?.wsUrl ?? env.LIGHTER_WS_URL;
    if (wsUrl !== undefined) config.wsUrl = wsUrl;
    const marginContract = this.options.config?.marginContract;
    if (marginContract !== undefined) config.marginContract = marginContract;
    const sender = this.options.config?.sender;
    if (sender !== undefined) config.sender = sender;
    const marginTokenDecimals = this.options.config?.marginTokenDecimals;
    if (marginTokenDecimals !== undefined) config.marginTokenDecimals = marginTokenDecimals;
    return config;
  }

  capabilities(): Promise<PerpsCapabilities> {
    const env = getEnv();
    const enabled = (this.options.config?.apiBaseUrl ?? env.LIGHTER_API_URL) !== undefined;
    const wsConfigured = (this.options.config?.wsUrl ?? env.LIGHTER_WS_URL) !== undefined;
    return Promise.resolve({
      provider: this.provider,
      enabled,
      markets: enabled,
      orders: enabled,
      margin: enabled,
      positions: enabled,
      funding: enabled,
      liquidation: enabled,
      apiKeys: enabled,
      streaming: enabled && wsConfigured,
      status: enabled ? "available_with_wallet" : "provider_config_required",
    });
  }

  /**
   * JSON REST client against `config.apiBaseUrl` with an 8s timeout. When
   * `signed` is set the request carries the per-key nonce auth headers and a
   * deterministic signature over `nonce + method + path + body` (see
   * `signRequest`). The nonce is incremented after every signed request;
   * persisting nonces across processes is a worker/db concern.
   */
  private async request(path: string, options: LighterRequestOptions = {}): Promise<unknown> {
    const { method = "GET", auth, body, signed = false } = options;
    const headers: Record<string, string> = { Accept: "application/json" };
    let bodyString: string | undefined;
    if (body !== undefined) {
      bodyString = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    if (signed) {
      if (auth === undefined) {
        throw new Error("Lighter signed requests require an auth context; resolve one via resolveAuth()");
      }
      const canonical = [auth.nonce.toString(), method, path, bodyString ?? ""].join("\n");
      const signature = await this.signRequest(canonical, auth);
      headers["X-Lighter-Key-Index"] = String(auth.apiKeyIndex);
      headers["X-Lighter-Public-Key"] = auth.publicKey;
      headers["X-Lighter-Nonce"] = auth.nonce.toString();
      headers["X-Lighter-Signature"] = signature;
      auth.nonce += 1n;
    }
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    };
    if (bodyString !== undefined) init.body = bodyString;
    const response = await fetch(joinUrl(this.assertConfigured().apiBaseUrl, path), init);
    if (!response.ok) {
      throw new Error(`Lighter API ${method} ${path} failed: HTTP ${response.status}`);
    }
    if (response.status === 204) return undefined;
    const raw: unknown = await response.json();
    return raw;
  }

  async listMarkets(): Promise<PerpMarket[]> {
    this.assertConfigured();
    const raw: unknown = await this.request("/api/v1/markets");
    return parseMarketList(raw);
  }

  override async getOrderBook(marketId: string): Promise<PerpOrderBookLevel[]> {
    this.assertConfigured();
    const raw: unknown = await this.request(`/api/v1/markets/${encodeURIComponent(marketId)}/orderbook`);
    return parseOrderBook(raw);
  }

  override async getFundingRate(marketId: string): Promise<string> {
    this.assertConfigured();
    const raw: unknown = await this.request(`/api/v1/markets/${encodeURIComponent(marketId)}`);
    return parseMarket(raw)?.fundingRatePerHour ?? "0";
  }

  override async getFills(orderId?: string): Promise<PerpFill[]> {
    this.assertConfigured();
    const path = orderId === undefined ? "/api/v1/fills" : `/api/v1/orders/${encodeURIComponent(orderId)}/fills`;
    const raw: unknown = await this.request(path);
    return parseFills(raw);
  }

  /**
   * Account lookup/discovery: `GET /api/v1/accounts?wallet={address}` then the
   * subaccounts list. When the API is unreachable or returns no account the
   * call throws a clear error (fail-closed).
   */
  async discoverAccount(address: Address): Promise<LighterAccountRef> {
    this.assertConfigured();
    let accountsRaw: unknown;
    try {
      accountsRaw = await this.request(`/api/v1/accounts?wallet=${encodeURIComponent(address)}`);
    } catch (error) {
      throw new Error(
        `Lighter account discovery failed for ${address}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const accountIndex = parseAccountIndex(accountsRaw);
    if (accountIndex === null) {
      throw new Error(
        `Lighter returned no account for wallet ${address}; fail-closed — cannot read account state without a verified account reference`,
      );
    }
    let subaccountsRaw: unknown;
    try {
      subaccountsRaw = await this.request(`/api/v1/accounts/${accountIndex}/subaccounts`);
    } catch (error) {
      throw new Error(
        `Lighter subaccount discovery failed for account ${accountIndex}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const subaccountIndex = parseSubaccountIndex(subaccountsRaw);
    if (subaccountIndex === null) {
      throw new Error(`Lighter returned no subaccounts for account ${accountIndex}; fail-closed`);
    }
    return { accountIndex, subaccountIndex };
  }

  async getAccountState(address: Address): Promise<PerpAccountState> {
    this.assertConfigured();
    const ref = await this.discoverAccount(address);
    const raw: unknown = await this.request(`/api/v1/accounts/${ref.accountIndex}/subaccounts/${ref.subaccountIndex}`);
    return parseAccountState(raw);
  }

  private buildOrderDraft(input: PerpOrderInput): Record<string, unknown> {
    const draft: Record<string, unknown> = {
      marketId: input.marketId,
      side: input.side === "long" ? "buy" : "sell",
      orderType: input.orderType,
      size: input.size,
      reduceOnly: input.reduceOnly ?? false,
    };
    if (input.price !== undefined) draft["price"] = input.price;
    if (input.leverage !== undefined) draft["leverage"] = input.leverage;
    return draft;
  }

  /**
   * Provider-native authorization plan: the wallet authorizes/signs
   * `signingPayload` per Lighter's model, and the caller relays
   * `submissionPayload` to the endpoint. Not an EVM transaction.
   */
  private buildAuthorizationPlan(signingPayload: Record<string, unknown>): ExecutionPlan {
    const config = this.assertConfigured();
    const endpoint = this.submissionEndpointFor(signingPayload);
    return {
      type: "provider_authorization",
      chainId: config.chainId,
      provider: "lighter",
      authorizationType: "custom",
      signingPayload,
      submissionPayload: {
        endpoint,
        method: "POST",
        body: signingPayload,
      },
      expiresAt: new Date(Date.now() + AUTHORIZATION_TTL_MS).toISOString(),
    };
  }

  private submissionEndpointFor(payload: Record<string, unknown>): string {
    if (payload["action"] === "cancel") {
      return `/api/v1/orders/${encodeURIComponent(asString(payload["orderId"]))}/cancel`;
    }
    if (payload["action"] === "close_position") {
      return `/api/v1/positions/${encodeURIComponent(asString(payload["marketId"]))}/close`;
    }
    return "/api/v1/orders";
  }

  private async lookupMarket(marketId: string): Promise<PerpMarket | null> {
    try {
      const raw: unknown = await this.request(`/api/v1/markets/${encodeURIComponent(marketId)}`);
      return parseMarket(raw);
    } catch (error) {
      log.warn(
        { marketId, error: error instanceof Error ? error.message : String(error) },
        "lighter market lookup failed; quoting at zero price",
      );
      return null;
    }
  }

  async quoteOrder(input: PerpOrderInput): Promise<PerpOrderQuote> {
    this.assertConfigured();
    const market = await this.lookupMarket(input.marketId);
    const markPrice = market?.markPrice ?? "";
    const price = markPrice === "" ? "0" : markPrice;
    const notional = multiplyDecimal(input.size, price);
    const leverage = input.leverage !== undefined && input.leverage > 0 ? input.leverage : 1;
    const estimatedMargin = divideDecimal(notional, String(leverage));
    return {
      provider: this.provider,
      marketId: input.marketId,
      side: input.side,
      size: input.size,
      estimatedFillPrice: price,
      estimatedMargin,
      fees: "0",
      executionPlan: this.buildAuthorizationPlan(this.buildOrderDraft(input)),
    };
  }

  buildOrder(input: PerpOrderInput): Promise<ExecutionPlan> {
    this.assertConfigured();
    return Promise.resolve(this.buildAuthorizationPlan(this.buildOrderDraft(input)));
  }

  cancelOrder(orderId: string): Promise<ExecutionPlan> {
    this.assertConfigured();
    return Promise.resolve(this.buildAuthorizationPlan({ action: "cancel", orderId }));
  }

  closePosition(marketId: string, size: string): Promise<ExecutionPlan> {
    this.assertConfigured();
    return Promise.resolve(this.buildAuthorizationPlan({ action: "close_position", marketId, size, reduceOnly: true }));
  }

  private requireMarginContract(config: LighterConfig): Address {
    if (config.marginContract === undefined) {
      throw new Error(
        "Lighter margin contract is not configured (LighterConfig.marginContract); the address is never guessed — set it from verified metadata",
      );
    }
    return config.marginContract;
  }

  private requireSender(config: LighterConfig): Address {
    if (config.sender === undefined) {
      throw new Error(
        "Lighter sender (execution account) is not configured (LighterConfig.sender); pass the caller's execution account via config",
      );
    }
    return config.sender;
  }

  depositMargin(amount: string, token: Address): Promise<ExecutionPlan> {
    const config = this.assertConfigured();
    const marginContract = this.requireMarginContract(config);
    const sender = this.requireSender(config);
    const data = encodeFunctionData({
      abi: LIGHTER_MARGIN_ABI,
      functionName: "deposit",
      args: [token, parseAmount(amount, config.marginTokenDecimals)],
    });
    return Promise.resolve({
      type: "transaction",
      chainId: config.chainId,
      from: sender,
      to: marginContract,
      value: 0n,
      data,
    });
  }

  withdrawMargin(amount: string, token: Address): Promise<ExecutionPlan> {
    const config = this.assertConfigured();
    const marginContract = this.requireMarginContract(config);
    const sender = this.requireSender(config);
    const data = encodeFunctionData({
      abi: LIGHTER_MARGIN_ABI,
      functionName: "withdraw",
      args: [token, parseAmount(amount, config.marginTokenDecimals)],
    });
    return Promise.resolve({
      type: "transaction",
      chainId: config.chainId,
      from: sender,
      to: marginContract,
      value: 0n,
      data,
    });
  }

  async reconcile(orderId: string): Promise<PerpExecutionState> {
    this.assertConfigured();
    try {
      const raw: unknown = await this.request(`/api/v1/orders/${encodeURIComponent(orderId)}`);
      return parseExecutionState(raw);
    } catch (error) {
      log.warn(
        { orderId, error: error instanceof Error ? error.message : String(error) },
        "lighter order reconciliation failed; reporting unknown",
      );
      return { status: "unknown" };
    }
  }

  /**
   * Resolve the caller's registered API-key slot into an auth context.
   * `nonce` starts at 0 in-process; persisting the authoritative nonce across
   * restarts is a worker/db concern (use `getNextNonce` to advance it).
   */
  async resolveAuth(userId: string, wallet: Address): Promise<LighterAuthContext> {
    if (this.keyResolver === undefined) {
      throw new Error("Lighter authenticated requests require a keyResolver; none is configured on the LighterAdapter");
    }
    const key = await this.keyResolver(userId, wallet);
    if (key === null) {
      throw new Error(`No Lighter API key is registered for user "${userId}" / wallet ${wallet}; fail-closed`);
    }
    return {
      apiKeyIndex: key.apiKeyIndex,
      publicKey: key.publicKey,
      privateKeyRef: key.secretReference,
      nonce: 0n,
    };
  }

  /**
   * Register/resolve the caller's API-key slot. Actual key creation happens on
   * Lighter's platform (dashboard); this adapter only exposes the slot the
   * operator has registered, via the injected keyResolver.
   */
  override async registerApiKey(registration: PerpApiKeyRegistration): Promise<PerpApiKeyRecord> {
    if (this.keyResolver === undefined) {
      throw new Error(
        "Lighter API keys are registered on Lighter's platform; configure a keyResolver on the LighterAdapter to expose the registered key",
      );
    }
    const key = await this.keyResolver(registration.userId, registration.wallet);
    if (key === null) {
      throw new Error(
        `No Lighter API key is registered for user "${registration.userId}" / wallet ${registration.wallet}`,
      );
    }
    return key;
  }

  /**
   * Deterministic signature over the canonical request payload
   * (nonce + method + path + body) via the injected per-call signer. The
   * adapter never sees the secret — only the key slot's secret reference.
   */
  async signRequest(payload: string, auth: LighterAuthContext): Promise<string> {
    if (this.signer === undefined) {
      throw new Error(
        "Lighter signing is not configured: inject a signer into the LighterAdapter (the adapter never stores secret keys)",
      );
    }
    if (auth.privateKeyRef === undefined) {
      throw new Error("Lighter signing requires a secret reference; the keyResolver must return one");
    }
    return this.signer(payload, auth.privateKeyRef);
  }

  /**
   * Next unused nonce for an auth context. The in-process nonce is advanced
   * here and after every signed request; persisting the nonce across worker
   * restarts is a worker/db concern.
   */
  override getNextNonce(auth: LighterAuthContext): Promise<bigint> {
    const next = auth.nonce + 1n;
    auth.nonce = next;
    return Promise.resolve(next);
  }

  private streamUnavailable(reason: string): PerpStreamHandles {
    const unavailable = (what: string): (() => Promise<void>) => {
      return () => Promise.reject(new Error(`Lighter streaming (${what}) is unavailable: ${reason}`));
    };
    return {
      prices: unavailable("prices"),
      orderBooks: unavailable("orderBooks"),
      accountState: unavailable("accountState"),
      close: () => Promise.resolve(),
    };
  }

  private handleStreamMessage(raw: unknown): void {
    if (!isRecord(raw)) return;
    const channel = asString(raw["channel"] ?? raw["channelName"] ?? raw["type"]);
    const marketId = asString(raw["marketId"] ?? raw["market"]);
    log.debug({ channel, marketId }, "lighter stream message received");
  }

  /**
   * WebSocket streaming over `LIGHTER_WS_URL` (global WebSocket on Node 24).
   * Channel names are modeled on Lighter's WS channels: prices, orderbooks,
   * and account state per address. Without a wsUrl the returned handles fail
   * closed with a clear error.
   */
  override stream(): Promise<PerpStreamHandles> {
    const config = this.assertConfigured();
    if (config.wsUrl === undefined) {
      return Promise.resolve(this.streamUnavailable("LIGHTER_WS_URL is not configured"));
    }
    if (typeof WebSocket !== "function") {
      return Promise.resolve(this.streamUnavailable("the global WebSocket constructor is unavailable in this runtime"));
    }
    let socket: WebSocket;
    try {
      socket = new WebSocket(config.wsUrl);
    } catch (error) {
      return Promise.resolve(
        this.streamUnavailable(`WebSocket creation failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    this.ws = socket;
    socket.onmessage = (event: MessageEvent): void => {
      const data: unknown = event.data;
      if (typeof data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      this.handleStreamMessage(parsed);
    };
    socket.addEventListener("error", () => {
      log.warn("lighter stream socket error");
    });
    const subscribe = (channel: string): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        const ws = this.ws;
        if (ws === null) {
          reject(new Error(`Lighter stream is closed; cannot subscribe to ${channel}`));
          return;
        }
        const onError = (): void => {
          reject(new Error(`Lighter WebSocket failed before subscribing to ${channel}`));
        };
        const sendSubscription = (): void => {
          ws.removeEventListener("error", onError);
          try {
            ws.send(JSON.stringify({ type: "subscribe", channel }));
            resolve();
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
        if (ws.readyState === WebSocket.OPEN) {
          sendSubscription();
        } else {
          ws.addEventListener("open", sendSubscription, { once: true });
          ws.addEventListener("error", onError, { once: true });
        }
      });
    return Promise.resolve({
      prices: () => subscribe("prices"),
      orderBooks: () => subscribe("orderbooks"),
      accountState: (address: Address) => subscribe(`account:${address}`),
      close: () => {
        this.ws?.close();
        this.ws = null;
        return Promise.resolve();
      },
    });
  }
}

export const lighterAdapter = new LighterAdapter();

export { log };
