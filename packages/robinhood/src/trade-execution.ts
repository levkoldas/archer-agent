import {
  cancelCryptoOrder,
  cancelEquityOrder,
  cancelOptionOrder,
  placeCryptoTrade,
  placeEquityTrade,
  placeOptionTrade,
  previewCryptoTrade,
  reviewEquityTrade,
  reviewOptionTrade,
  storedCryptoIntentSchema,
  storedEquityIntentSchema,
  storedOptionIntentSchema,
} from "./index.js";
import type { StoredCryptoIntent, StoredEquityIntent, StoredOptionIntent } from "./index.js";
import type { RobinhoodMcpSession } from "./index.js";

type StoredTradeIntent = StoredEquityIntent | StoredOptionIntent | StoredCryptoIntent;

function parseStoredIntent(raw: unknown): StoredTradeIntent {
  const equity = storedEquityIntentSchema.safeParse(raw);
  if (equity.success) return equity.data;
  const option = storedOptionIntentSchema.safeParse(raw);
  if (option.success) return option.data;
  const crypto = storedCryptoIntentSchema.safeParse(raw);
  if (crypto.success) return crypto.data;
  throw new Error("Trade intent does not match a supported asset-class adapter");
}

/**
 * Dispatch the deterministic review/preview call by asset class (§10.6, §11.4).
 */
export async function reviewTradeIntent(userId: string, rawIntent: unknown, session?: RobinhoodMcpSession) {
  const intent = parseStoredIntent(rawIntent);
  switch (intent.assetClass) {
    case "equity":
      return reviewEquityTrade(userId, intent, session);
    case "option":
      return reviewOptionTrade(userId, intent, session);
    case "crypto":
      return previewCryptoTrade(userId, intent, session);
  }
}

/**
 * Exactly-one placement attempt by asset class (§11.4). The caller supplies a
 * deterministic ref_id; ambiguous results are never retried here.
 */
export async function placeTradeIntent(
  userId: string,
  rawIntent: unknown,
  accountNumber: string,
  refId: string,
  session?: RobinhoodMcpSession,
) {
  const intent = parseStoredIntent(rawIntent);
  switch (intent.assetClass) {
    case "equity":
      return placeEquityTrade(userId, intent, accountNumber, refId, session);
    case "option":
      return placeOptionTrade(userId, intent, accountNumber, refId, session);
    case "crypto":
      return placeCryptoTrade(userId, intent, accountNumber, refId, session);
  }
}

/**
 * Cancel an exact Robinhood order by asset class (§11.7). Never cancel by
 * symbol alone when multiple open orders exist.
 */
export async function cancelOrderByAssetClass(
  userId: string,
  assetClass: "equity" | "option" | "crypto",
  orderId: string,
  accountNumber?: string,
  session?: RobinhoodMcpSession,
) {
  switch (assetClass) {
    case "equity":
      return cancelEquityOrder(userId, orderId, accountNumber, session);
    case "option":
      return cancelOptionOrder(userId, orderId, accountNumber, session);
    case "crypto":
      return cancelCryptoOrder(userId, orderId, accountNumber, session);
  }
}
