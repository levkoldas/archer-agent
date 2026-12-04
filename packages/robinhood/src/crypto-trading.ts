import { z } from "zod";
import { getAgenticAccount, getCryptoOrders, getPortfolioSnapshot } from "./brokerage.js";
import { createRobinhoodMcpSession, type RobinhoodMcpSession } from "./mcp-client.js";
import { normalizePreview } from "./trade-preview.js";
import type { NormalizedPreview } from "./trade-preview.js";

export const storedCryptoIntentSchema = z.object({
  assetClass: z.literal("crypto"),
  currencyPairId: z.string(),
  side: z.enum(["buy", "sell"]),
  quantity: z.string().nullable(),
  notionalUsd: z.string().nullable(),
  orderType: z.enum(["market", "limit", "stop", "stop_limit"]),
  limitPrice: z.string().nullable(),
  stopPrice: z.string().nullable(),
  timeInForce: z.enum(["day", "gtc"]),
});
export type StoredCryptoIntent = z.infer<typeof storedCryptoIntentSchema>;

function cryptoOrderBase(accountNumber: string, intent: StoredCryptoIntent) {
  if (intent.notionalUsd && intent.orderType !== "market") {
    throw new Error("Robinhood dollar-notional crypto orders are supported only for market orders");
  }
  return {
    account_number: accountNumber,
    currency_pair_id: intent.currencyPairId.toLowerCase(),
    side: intent.side,
    type: intent.orderType === "stop" ? "stop_market" : intent.orderType,
    ...(intent.quantity ? { quantity: intent.quantity } : {}),
    ...(intent.notionalUsd ? { dollar_amount: intent.notionalUsd } : {}),
    ...(intent.limitPrice ? { limit_price: intent.limitPrice } : {}),
    ...(intent.stopPrice ? { stop_price: intent.stopPrice } : {}),
  };
}

export async function previewCryptoTrade(
  userId: string,
  rawIntent: StoredCryptoIntent,
  session?: RobinhoodMcpSession,
): Promise<{ accountNumber: string; request: ReturnType<typeof cryptoOrderBase>; preview: NormalizedPreview }> {
  const intent = storedCryptoIntentSchema.parse(rawIntent);
  const account = await getAgenticAccount(userId, session);
  const portfolio = await getPortfolioSnapshot(userId, "strict", session);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const base = cryptoOrderBase(account.account_number, intent);
    const raw = await ownedSession.callApplicationTool("preview_crypto_order", "previewCryptoOrder", base);
    return {
      accountNumber: account.account_number,
      request: base,
      preview: normalizePreview(
        {
          quantity: intent.quantity,
          notionalUsd: intent.notionalUsd,
          limitPrice: intent.limitPrice,
          buyingPowerUsd: portfolio.buyingPower,
        },
        raw,
      ),
    };
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function placeCryptoTrade(
  userId: string,
  rawIntent: StoredCryptoIntent,
  accountNumber: string,
  refId: string,
  session?: RobinhoodMcpSession,
) {
  const intent = storedCryptoIntentSchema.parse(rawIntent);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const request = { ...cryptoOrderBase(accountNumber, intent), ref_id: refId };
    const raw = await ownedSession.callApplicationTool("place_crypto_order", "placeCryptoOrder", request);
    const orderId = firstString(raw, ["order_id", "id"]);
    return { request, raw, orderId: orderId ?? null };
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function cancelCryptoOrder(
  userId: string,
  orderId: string,
  accountNumber?: string,
  session?: RobinhoodMcpSession,
) {
  const account = accountNumber ? { account_number: accountNumber } : await getAgenticAccount(userId, session);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const raw = await ownedSession.callApplicationTool("cancel_crypto_order", "cancelCryptoOrder", {
      account_number: account.account_number,
      order_id: orderId,
    });
    return { raw, orderId };
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function findCryptoOrderForReconciliation(
  userId: string,
  input: { symbol: string; refId: string; robinhoodOrderId?: string | null },
  session?: RobinhoodMcpSession,
) {
  const orders = await getCryptoOrders(userId, { symbol: input.symbol }, session);
  if (input.robinhoodOrderId) {
    const exact = orders.find((order) => order.id === input.robinhoodOrderId);
    if (exact) return exact;
  }
  const byReference = orders.filter((order) => order.ref_id === input.refId);
  return byReference.length === 1 ? (byReference[0] ?? null) : null;
}

function firstString(root: unknown, keys: readonly string[]): string | undefined {
  const wanted = new Set(keys);
  const queue: unknown[] = [root];
  while (queue.length > 0) {
    const value = queue.shift();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      queue.push(...(value as unknown[]));
      continue;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (wanted.has(key) && (typeof child === "string" || typeof child === "number")) return String(child);
      if (child && typeof child === "object") queue.push(child);
    }
  }
  return undefined;
}
