import { z } from "zod";
import { getAgenticAccount, getEquityOrders, getPortfolioSnapshot } from "./brokerage.js";
import { createRobinhoodMcpSession, type RobinhoodMcpSession } from "./mcp-client.js";
import { normalizePreview } from "./trade-preview.js";
import type { NormalizedPreview } from "./trade-preview.js";

export const storedEquityIntentSchema = z.object({
  assetClass: z.literal("equity"),
  symbol: z.string(),
  side: z.enum(["buy", "sell"]),
  quantity: z.string().nullable(),
  notionalUsd: z.string().nullable(),
  orderType: z.enum(["market", "limit", "stop", "stop_limit"]),
  limitPrice: z.string().nullable(),
  stopPrice: z.string().nullable(),
  timeInForce: z.enum(["day", "gtc"]),
  extendedHours: z.boolean(),
});
export type StoredEquityIntent = z.infer<typeof storedEquityIntentSchema>;

export function orderType(value: StoredEquityIntent["orderType"]): string {
  return value === "stop" ? "stop_market" : value;
}

export function timeInForce(value: StoredEquityIntent["timeInForce"]): string {
  return value === "day" ? "gfd" : "gtc";
}

function marketHours(extended: boolean): string {
  return extended ? "extended_hours" : "regular_hours";
}

function equityOrderBase(accountNumber: string, intent: StoredEquityIntent) {
  if (intent.notionalUsd && intent.orderType !== "market") {
    throw new Error("Robinhood dollar-notional equity orders are supported only for market orders");
  }
  return {
    account_number: accountNumber,
    symbol: intent.symbol.toUpperCase(),
    side: intent.side,
    type: orderType(intent.orderType),
    ...(intent.quantity ? { quantity: intent.quantity } : {}),
    ...(intent.notionalUsd ? { dollar_amount: intent.notionalUsd } : {}),
    ...(intent.limitPrice ? { limit_price: intent.limitPrice } : {}),
    ...(intent.stopPrice ? { stop_price: intent.stopPrice } : {}),
    time_in_force: timeInForce(intent.timeInForce),
    market_hours: marketHours(intent.extendedHours),
  };
}

export async function reviewEquityTrade(
  userId: string,
  rawIntent: StoredEquityIntent,
  session?: RobinhoodMcpSession,
): Promise<{ accountNumber: string; request: ReturnType<typeof equityOrderBase>; preview: NormalizedPreview }> {
  const intent = storedEquityIntentSchema.parse(rawIntent);
  const account = await getAgenticAccount(userId, session);
  if (!account.agentic_allowed) throw new Error("Selected Robinhood account is not enabled for agentic placement");
  const portfolio = await getPortfolioSnapshot(userId, "strict", session);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const base = equityOrderBase(account.account_number, intent);
    const raw = await ownedSession.callApplicationTool("review_equity_order", "reviewEquityOrder", base);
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

export async function placeEquityTrade(
  userId: string,
  rawIntent: StoredEquityIntent,
  accountNumber: string,
  refId: string,
  session?: RobinhoodMcpSession,
) {
  const intent = storedEquityIntentSchema.parse(rawIntent);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const request = { ...equityOrderBase(accountNumber, intent), ref_id: refId };
    const raw = await ownedSession.callApplicationTool("place_equity_order", "placeEquityOrder", request);
    const orderId = firstString(raw, ["order_id", "id"]);
    return { request, raw, orderId: orderId ?? null };
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function cancelEquityOrder(
  userId: string,
  orderId: string,
  accountNumber?: string,
  session?: RobinhoodMcpSession,
) {
  const account = accountNumber ? { account_number: accountNumber } : await getAgenticAccount(userId, session);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const raw = await ownedSession.callApplicationTool("cancel_equity_order", "cancelEquityOrder", {
      account_number: account.account_number,
      order_id: orderId,
    });
    return { raw, orderId };
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function findEquityOrderForReconciliation(
  userId: string,
  input: { symbol: string; refId: string; robinhoodOrderId?: string | null },
  session?: RobinhoodMcpSession,
) {
  const orders = await getEquityOrders(userId, { symbol: input.symbol }, session);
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
