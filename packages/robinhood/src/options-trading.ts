import { z } from "zod";
import { getAgenticAccount, getOptionOrders, getPortfolioSnapshot } from "./brokerage.js";
import { createRobinhoodMcpSession, type RobinhoodMcpSession } from "./mcp-client.js";
import { normalizePreview } from "./trade-preview.js";
import type { NormalizedPreview } from "./trade-preview.js";

export const storedOptionIntentSchema = z.object({
  assetClass: z.literal("option"),
  optionSymbol: z.string(),
  side: z.enum(["buy", "sell"]),
  quantity: z.string().nullable(),
  orderType: z.enum(["market", "limit", "stop", "stop_limit"]),
  limitPrice: z.string().nullable(),
  stopPrice: z.string().nullable(),
  timeInForce: z.enum(["day", "gtc"]),
  extendedHours: z.boolean(),
});
export type StoredOptionIntent = z.infer<typeof storedOptionIntentSchema>;

function optionOrderBase(accountNumber: string, intent: StoredOptionIntent) {
  return {
    account_number: accountNumber,
    option_symbol: intent.optionSymbol.toUpperCase(),
    side: intent.side,
    type: intent.orderType === "stop" ? "stop_market" : intent.orderType,
    quantity: intent.quantity ?? undefined,
    ...(intent.limitPrice ? { limit_price: intent.limitPrice } : {}),
    ...(intent.stopPrice ? { stop_price: intent.stopPrice } : {}),
    time_in_force: intent.timeInForce === "day" ? "gfd" : "gtc",
  };
}

export async function reviewOptionTrade(
  userId: string,
  rawIntent: StoredOptionIntent,
  session?: RobinhoodMcpSession,
): Promise<{ accountNumber: string; request: ReturnType<typeof optionOrderBase>; preview: NormalizedPreview }> {
  const intent = storedOptionIntentSchema.parse(rawIntent);
  const account = await getAgenticAccount(userId, session);
  const portfolio = await getPortfolioSnapshot(userId, "strict", session);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const base = optionOrderBase(account.account_number, intent);
    const raw = await ownedSession.callApplicationTool("review_option_order", "reviewOptionOrder", base);
    return {
      accountNumber: account.account_number,
      request: base,
      preview: normalizePreview(
        {
          quantity: intent.quantity,
          notionalUsd: null,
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

export async function placeOptionTrade(
  userId: string,
  rawIntent: StoredOptionIntent,
  accountNumber: string,
  refId: string,
  session?: RobinhoodMcpSession,
) {
  const intent = storedOptionIntentSchema.parse(rawIntent);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const request = { ...optionOrderBase(accountNumber, intent), ref_id: refId };
    const raw = await ownedSession.callApplicationTool("place_option_order", "placeOptionOrder", request);
    const orderId = firstString(raw, ["order_id", "id"]);
    return { request, raw, orderId: orderId ?? null };
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function cancelOptionOrder(
  userId: string,
  orderId: string,
  accountNumber?: string,
  session?: RobinhoodMcpSession,
) {
  const account = accountNumber ? { account_number: accountNumber } : await getAgenticAccount(userId, session);
  const ownedSession = session ?? (await createRobinhoodMcpSession(userId));
  const ownsSession = session === undefined;
  try {
    const raw = await ownedSession.callApplicationTool("cancel_option_order", "cancelOptionOrder", {
      account_number: account.account_number,
      order_id: orderId,
    });
    return { raw, orderId };
  } finally {
    if (ownsSession) await ownedSession.client.close();
  }
}

export async function findOptionOrderForReconciliation(
  userId: string,
  input: { symbol: string; refId: string; robinhoodOrderId?: string | null },
  session?: RobinhoodMcpSession,
) {
  const orders = await getOptionOrders(userId, { symbol: input.symbol }, session);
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
