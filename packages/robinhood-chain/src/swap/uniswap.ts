/**
 * Uniswap Trading API integration for Robinhood Chain.
 *
 * Direct EVM swaps use the documented direct-approval flow:
 *   /check_approval -> /quote -> /swap
 * with `x-permit2-disabled: true` consistently applied. Gasless requests use
 * Permit2 + UniswapX (`UNISWAPX_LATEST`), which resolves to Dutch V3 on
 * Robinhood Chain:
 *   /check_approval -> /quote -> wallet signs permitData -> /order
 */
import { z } from "zod";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { getEnv } from "@robinhood-agent/config";
import type { TransactionPlan, TypedDataPlan } from "@robinhood-agent/chain";
import { createLogger } from "@robinhood-agent/logging";
import { fetchWithTimeout } from "../http/fetch-with-timeout.js";
import { waitForPermit } from "../http/distributed-limiter.js";
import { PROVIDER_OPERATION_SWAP, providerRateBudget } from "./capabilities.js";
import { SwapProviderError, type SwapApprovalRequirement, type SwapQuote, type SwapRequest } from "./types.js";

const log = createLogger({ component: "uniswap-swap" });

/** Pace through the shared distributed limiter; limiter errors fail open. */
async function paceUniswap(provider: "uniswap" | "uniswapx"): Promise<void> {
  try {
    const budget = providerRateBudget(provider);
    if (budget) await waitForPermit(provider, PROVIDER_OPERATION_SWAP, budget, { timeoutMs: 8_000 });
  } catch (error) {
    if (error instanceof Error && error.name === "RateLimitWaitError") {
      throw new SwapProviderError(provider, "rate_limited", "Uniswap Trading API rate limit reached", 429);
    }
    log.warn(
      { error: error instanceof Error ? error.message : String(error), provider },
      "Uniswap distributed limiter unavailable; proceeding",
    );
  }
}

const EVM_ROUTINGS = new Set(["CLASSIC", "WRAP", "UNWRAP", "BRIDGE"]);
const INTENT_ROUTINGS = new Set(["DUTCH_V2", "DUTCH_V3", "LIMIT_ORDER", "PRIORITY"]);

const apiTransactionSchema = z.object({
  to: z.string(),
  from: z.string().optional(),
  data: z.string(),
  value: z.string().optional(),
  gasLimit: z.string().optional(),
  gas: z.union([z.string(), z.number()]).optional(),
  chainId: z.number().optional(),
});
type ApiTransaction = z.infer<typeof apiTransactionSchema>;

const checkApprovalSchema = z.object({
  approval: apiTransactionSchema.nullable().optional(),
  cancel: apiTransactionSchema.nullable().optional(),
});

const tokenAmountSchema = z.object({
  amount: z.string(),
  token: z.string(),
  maximumAmount: z.string().optional(),
  minimumAmount: z.string().optional(),
  recipient: z.string().optional(),
});

const quoteObjectSchema = z
  .object({
    quoteId: z.string().optional(),
    input: tokenAmountSchema.optional(),
    output: tokenAmountSchema.optional(),
    route: z.unknown().optional(),
    classicGasUseEstimate: z.string().optional(),
    gasUseEstimate: z.string().optional(),
  })
  .passthrough();

const permitDataSchema = z.object({
  domain: z.record(z.string(), z.unknown()),
  types: z.record(z.string(), z.array(z.object({ name: z.string(), type: z.string() }))),
  values: z.record(z.string(), z.unknown()).optional(),
  message: z.record(z.string(), z.unknown()).optional(),
  primaryType: z.string().optional(),
});

const quoteResponseSchema = z.object({
  requestId: z.string().optional(),
  quote: quoteObjectSchema,
  routing: z.string(),
  isTokenApprovalApplicable: z.boolean().optional(),
  permitData: permitDataSchema.nullable().optional(),
});

const swapResponseSchema = z.object({ swap: apiTransactionSchema });
const orderResponseSchema = z.object({ orderId: z.string(), orderStatus: z.string().optional() });
const ordersResponseSchema = z.object({
  orders: z.array(z.object({
    orderId: z.string(),
    orderStatus: z.string(),
    chainId: z.number().int(),
    txHash: z.string().nullish(),
  })),
});

function providerError(provider: "uniswap" | "uniswapx", status: number, body: string): SwapProviderError {
  if (status === 429)
    return new SwapProviderError(provider, "rate_limited", "Uniswap Trading API rate limit reached", status);
  if (status === 401 || status === 403) {
    return new SwapProviderError(
      provider,
      "provider_unauthorized",
      "Uniswap Trading API request is unauthorized",
      status,
    );
  }
  if (status === 404)
    return new SwapProviderError(provider, "no_liquidity", "Uniswap returned no quote for this route", status);
  if (status === 400 || status === 422) {
    const lower = body.toLowerCase();
    if (lower.includes("no quote") || lower.includes("no route") || lower.includes("insufficient liquidity")) {
      return new SwapProviderError(provider, "no_liquidity", "Uniswap returned no route for this pair", status);
    }
    return new SwapProviderError(
      provider,
      "invalid_request",
      `Uniswap rejected the request: ${body.slice(0, 220)}`,
      status,
    );
  }
  if (status >= 500)
    return new SwapProviderError(
      provider,
      "provider_unavailable",
      "Uniswap Trading API is temporarily unavailable",
      status,
    );
  return new SwapProviderError(
    provider,
    "provider_api_error",
    `Uniswap Trading API failed with HTTP ${status}`,
    status,
  );
}

function toTransactionPlan(request: SwapRequest, transaction: ApiTransaction): TransactionPlan {
  if (
    !isAddress(transaction.to) ||
    BigInt(transaction.to) === 0n ||
    !isHex(transaction.data) ||
    transaction.data === "0x"
  ) {
    throw new SwapProviderError("uniswap", "provider_api_error", "Uniswap returned an invalid transaction");
  }
  return {
    type: "transaction",
    chainId: transaction.chainId ?? request.chainId,
    from: request.taker,
    to: getAddress(transaction.to),
    value: transaction.value ? BigInt(transaction.value) : 0n,
    data: transaction.data,
  };
}

function decodeApproval(transaction: ApiTransaction): { spender: Address; amount: bigint } {
  const data = transaction.data;
  if (!isHex(data) || !data.toLowerCase().startsWith("0x095ea7b3") || data.length < 138) {
    throw new SwapProviderError(
      "uniswap",
      "provider_api_error",
      "Uniswap approval response did not contain ERC-20 approve calldata",
    );
  }
  const spenderRaw = `0x${data.slice(34, 74)}`;
  if (!isAddress(spenderRaw) || BigInt(spenderRaw) === 0n) {
    throw new SwapProviderError(
      "uniswap",
      "provider_api_error",
      "Uniswap approval response contained an invalid spender",
    );
  }
  return { spender: getAddress(spenderRaw), amount: BigInt(`0x${data.slice(74, 138)}`) };
}

function protocolPathFromRoute(route: unknown, routing: string): string[] {
  const names = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    for (const key of ["type", "protocol", "protocolName"]) {
      if (typeof record[key] === "string") names.add(record[key]);
    }
    for (const child of Object.values(record)) {
      if (Array.isArray(child) || (child && typeof child === "object")) visit(child);
    }
  };
  visit(route);
  return names.size > 0 ? [...names] : [routing];
}

class UniswapTradingApiClient {
  constructor(
    private readonly apiKey?: string,
    private readonly baseUrl?: string,
  ) {}

  private headers(permit2Disabled: boolean): Record<string, string> {
    const apiKey = this.apiKey ?? getEnv().UNISWAP_API_KEY;
    // Note: no `x-universal-router-version` header. Chain 4663 has no
    // Universal Router 2.0 deployment (Uniswap uses 2.1.1 there), and Uniswap
    // explicitly rejects 2.0 requests on Robinhood Chain. Omitting the header
    // lets the Trading API select the correct chain-specific router default.
    return {
      accept: "application/json",
      "content-type": "application/json",
      "x-permit2-disabled": permit2Disabled ? "true" : "false",
      ...(apiKey ? { "x-api-key": apiKey } : {}),
    };
  }

  private async postJson<T>(
    path: string,
    body: Record<string, unknown>,
    schema: z.ZodType<T>,
    permit2Disabled: boolean,
    provider: "uniswap" | "uniswapx",
  ): Promise<T> {
    await paceUniswap(provider);
    const apiKey = this.apiKey ?? getEnv().UNISWAP_API_KEY;
    if (!apiKey) throw new SwapProviderError(provider, "provider_unauthorized", "UNISWAP_API_KEY is not configured");
    const baseUrl = this.baseUrl ?? getEnv().UNISWAP_API_URL;
    const response = await fetchWithTimeout(
      `${baseUrl}${path}`,
      {
        method: "POST",
        headers: this.headers(permit2Disabled),
        body: JSON.stringify(body),
        cache: "no-store",
      },
      getEnv().SWAP_PROVIDER_TIMEOUT_MS,
    );
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw providerError(provider, response.status, text);
    }
    return schema.parse(await response.json());
  }

  private quoteBody(request: SwapRequest): Record<string, unknown> {
    const gasless = request.gasless === true;
    return {
      tokenIn: request.sellToken,
      tokenOut: request.buyToken,
      tokenInChainId: request.chainId,
      tokenOutChainId: request.chainId,
      amount: request.sellAmount.toString(),
      type: "EXACT_INPUT",
      swapper: request.taker,
      routingPreference: "BEST_PRICE",
      // Protocols stay unset for ordinary BEST_PRICE quotes so the router may
      // choose between AMM pools and UniswapX (UniswapX V3 supports chain
      // 4663). Only explicit gasless requests pin UNISWAPX_LATEST.
      ...(gasless ? { protocols: ["UNISWAPX_LATEST"] } : {}),
      ...(request.slippageBps !== undefined
        ? { slippageTolerance: request.slippageBps / 100 }
        : { autoSlippage: "DEFAULT" }),
    };
  }

  private async checkApproval(request: SwapRequest, permit2Disabled: boolean): Promise<SwapApprovalRequirement | null> {
    const provider = request.gasless === true ? "uniswapx" : "uniswap";
    const response = await this.postJson(
      "/check_approval",
      {
        walletAddress: request.taker,
        token: request.sellToken,
        amount: request.sellAmount.toString(),
        chainId: request.chainId,
        tokenOut: request.buyToken,
        tokenOutChainId: request.chainId,
      },
      checkApprovalSchema,
      permit2Disabled,
      provider,
    );
    if (!response.approval) return null;
    const decoded = decodeApproval(response.approval);
    const approvalPlan = toTransactionPlan(request, response.approval);
    const cancelPlan = response.cancel ? toTransactionPlan(request, response.cancel) : undefined;
    return {
      token: getAddress(request.sellToken),
      spender: decoded.spender,
      amount: decoded.amount,
      source: provider,
      executionPlan: approvalPlan,
      ...(cancelPlan ? { cancelExecutionPlan: cancelPlan } : {}),
    };
  }

  /** Quote either a direct Uniswap Protocol swap or Robinhood Chain UniswapX Dutch V3 intent. */
  async quote(request: SwapRequest): Promise<SwapQuote | null> {
    const gasless = request.gasless === true;
    const provider = gasless ? "uniswapx" : "uniswap";
    const permit2Disabled = !gasless;
    const [approval, parsed] = await Promise.all([
      this.checkApproval(request, permit2Disabled),
      this.postJson("/quote", this.quoteBody(request), quoteResponseSchema, permit2Disabled, provider),
    ]);
    const quote = parsed.quote;
    const input = quote.input;
    const output = quote.output;
    if (!input?.amount || !output?.amount || !isAddress(input.token) || !isAddress(output.token)) {
      throw new SwapProviderError(
        provider,
        "provider_api_error",
        "Uniswap quote omitted normalized input/output amounts",
      );
    }
    const path = protocolPathFromRoute(quote.route, parsed.routing);
    const base = {
      chainId: request.chainId,
      sellToken: getAddress(input.token),
      buyToken: getAddress(output.token),
      sellAmount: BigInt(input.amount),
      buyAmount: BigInt(output.amount),
      ...(output.minimumAmount ? { minimumBuyAmount: BigInt(output.minimumAmount) } : {}),
      ...(input.maximumAmount ? { maximumSellAmount: BigInt(input.maximumAmount) } : {}),
      ...((quote.classicGasUseEstimate ?? quote.gasUseEstimate)
        ? { gasEstimate: BigInt(quote.classicGasUseEstimate ?? quote.gasUseEstimate ?? "0") }
        : {}),
      protocolPath: path,
      ...(quote.quoteId ? { quoteId: quote.quoteId } : {}),
      ...(approval ? { approval } : {}),
    };

    // A token approval is an independent state transition. Do not construct
    // the final Uniswap transaction/order until that approval has confirmed;
    // the caller must re-run check_approval + quote against fresh state.
    if (approval) {
      return {
        provider,
        ...base,
        routeKind: gasless ? "intent" : "amm",
      };
    }

    if (gasless) {
      if (!INTENT_ROUTINGS.has(parsed.routing)) {
        throw new SwapProviderError(
          "uniswapx",
          "unsupported_provider_flow",
          `Expected a UniswapX route but received ${parsed.routing}`,
        );
      }
      const permit = parsed.permitData;
      const message = permit?.values ?? permit?.message;
      if (!permit || !message) {
        throw new SwapProviderError(
          "uniswapx",
          "provider_api_error",
          "UniswapX quote did not return Permit2 EIP-712 data",
        );
      }
      const primaryType = permit.primaryType ?? Object.keys(permit.types).find((name) => name !== "EIP712Domain");
      if (!primaryType) {
        throw new SwapProviderError("uniswapx", "provider_api_error", "UniswapX Permit2 data omitted primaryType");
      }
      const plan: TypedDataPlan = {
        type: "typed_data",
        chainId: request.chainId,
        domain: permit.domain,
        types: permit.types,
        primaryType,
        message,
        relay: { provider: "uniswapx", submissionPayload: { quote, routing: parsed.routing } },
      };
      return {
        provider: "uniswapx",
        ...base,
        routeKind: "intent",
        executionPlan: plan,
      };
    }

    if (!EVM_ROUTINGS.has(parsed.routing)) {
      throw new SwapProviderError(
        "uniswap",
        "unsupported_provider_flow",
        `Expected an EVM swap route but received ${parsed.routing}`,
      );
    }
    const swap = await this.postJson(
      "/swap",
      { quote, simulateTransaction: false },
      swapResponseSchema,
      true,
      "uniswap",
    );
    return {
      provider: "uniswap",
      ...base,
      routeKind: "amm",
      executionPlan: toTransactionPlan(request, swap.swap),
    };
  }
}

export const uniswapTradingApiClient = new UniswapTradingApiClient();

/** Submit the exact UniswapX quote approved by the user. */
export async function submitUniswapXOrder(
  orderPayload: unknown,
  signature: Hex,
  _quoteId?: string,
  apiKey?: string,
): Promise<{ orderHash: string } | null> {
  const key = apiKey ?? getEnv().UNISWAP_API_KEY;
  if (!key) throw new SwapProviderError("uniswapx", "provider_unauthorized", "UNISWAP_API_KEY is not configured");
  const record = orderPayload && typeof orderPayload === "object" ? (orderPayload as Record<string, unknown>) : {};
  if (!record["quote"] || typeof record["routing"] !== "string") {
    throw new SwapProviderError("uniswapx", "invalid_request", "Approved UniswapX relay payload is incomplete");
  }
  const baseUrl = getEnv().UNISWAP_API_URL;
  const response = await fetchWithTimeout(`${baseUrl}/order`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify({ quote: record["quote"], routing: record["routing"], signature }),
    cache: "no-store",
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw providerError("uniswapx", response.status, text);
  }
  const payload = orderResponseSchema.parse(await response.json());
  return { orderHash: payload.orderId };
}

/** Poll a UniswapX order through the current `/orders` endpoint. */
export async function getUniswapXOrderStatus(
  orderId: string,
  chainId: number,
  apiKey?: string,
): Promise<{ status: "open" | "filled" | "expired" | "cancelled" | "unknown"; fillTxHashes: Hex[] } | null> {
  const key = apiKey ?? getEnv().UNISWAP_API_KEY;
  if (!key) throw new SwapProviderError("uniswapx", "provider_unauthorized", "UNISWAP_API_KEY is not configured");
  const baseUrl = getEnv().UNISWAP_API_URL;
  await paceUniswap("uniswapx");
  const query = new URLSearchParams({ orderId });
  const response = await fetchWithTimeout(`${baseUrl}/orders?${query.toString()}`, {
    headers: { accept: "application/json", "x-api-key": key },
    cache: "no-store",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw providerError("uniswapx", response.status, "");
  const payload = ordersResponseSchema.parse(await response.json());
  const matching = payload.orders.filter((entry) => entry.orderId === orderId && entry.chainId === chainId);
  if (matching.length > 1) {
    throw new SwapProviderError("uniswapx", "provider_api_error", "Uniswap returned duplicate order records");
  }
  const order = matching[0];
  if (!order) return null;
  switch (order.orderStatus) {
    case "filled": {
      const hash = order.txHash;
      const fillTxHashes = hash && isHex(hash) && /^0x[0-9a-fA-F]{64}$/.test(hash) ? [hash] : [];
      return { status: "filled", fillTxHashes };
    }
    case "expired":
    case "cancelled":
      return { status: order.orderStatus, fillTxHashes: [] };
    case "open":
    case "unverified":
      return { status: "open", fillTxHashes: [] };
    default:
      return { status: "unknown", fillTxHashes: [] };
  }
}
