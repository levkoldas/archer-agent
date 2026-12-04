import { createHash, randomUUID } from "node:crypto";
import { Decimal } from "decimal.js";
import { z } from "zod";

Decimal.set({ precision: 50, rounding: Decimal.ROUND_HALF_EVEN, toExpNeg: -40, toExpPos: 40 });

export function decimal(value: string | Decimal): Decimal {
  return value instanceof Decimal ? value : new Decimal(value);
}

export const decimalStringSchema = z.string().superRefine((value, ctx) => {
  try {
    const parsed = new Decimal(value);
    if (!parsed.isFinite()) ctx.addIssue({ code: "custom", message: "must be a finite decimal string" });
  } catch {
    ctx.addIssue({ code: "custom", message: "must be a valid decimal string" });
  }
});

export const positiveDecimalStringSchema = z.string().superRefine((value, ctx) => {
  try {
    const parsed = new Decimal(value);
    if (!parsed.isFinite() || !parsed.isPositive())
      ctx.addIssue({ code: "custom", message: "must be a finite positive decimal string" });
  } catch {
    ctx.addIssue({ code: "custom", message: "must be a valid decimal string" });
  }
});

export const normalizeDecimal = (value: string | undefined | null): string | null => {
  if (value === undefined || value === null) return null;
  return new Decimal(value).toFixed();
};

// ---------------------------------------------------------------------------
// §11.3 Trade intent input (discriminated by asset class)
// ---------------------------------------------------------------------------
const decimalString = decimalStringSchema;

const equityOrderSchema = z.object({
  assetClass: z.literal("equity"),
  symbol: z
    .string()
    .trim()
    .min(1)
    .max(16)
    .transform((value) => value.toUpperCase()),
  side: z.enum(["buy", "sell"]),
  quantity: decimalString.optional(),
  notionalUsd: decimalString.optional(),
  orderType: z.enum(["market", "limit", "stop", "stop_limit"]),
  limitPrice: decimalString.optional(),
  stopPrice: decimalString.optional(),
  timeInForce: z.enum(["day", "gtc"]).default("day"),
  extendedHours: z.boolean().default(false),
});

const optionOrderSchema = z.object({
  assetClass: z.literal("option"),
  optionSymbol: z.string().trim().min(1).max(128),
  side: z.enum(["buy", "sell"]),
  quantity: decimalString,
  orderType: z.enum(["market", "limit", "stop", "stop_limit"]),
  limitPrice: decimalString.optional(),
  stopPrice: decimalString.optional(),
  timeInForce: z.enum(["day", "gtc"]).default("day"),
  extendedHours: z.boolean().default(false),
});

const cryptoOrderSchema = z.object({
  assetClass: z.literal("crypto"),
  currencyPairId: z.string().trim().min(1).max(64),
  side: z.enum(["buy", "sell"]),
  quantity: decimalString.optional(),
  notionalUsd: decimalString.optional(),
  orderType: z.enum(["market", "limit", "stop", "stop_limit"]),
  limitPrice: decimalString.optional(),
  stopPrice: decimalString.optional(),
  timeInForce: z.enum(["day", "gtc"]).default("day"),
});

const tradeIntentShape = z.discriminatedUnion("assetClass", [equityOrderSchema, optionOrderSchema, cryptoOrderSchema]);
export type TradeIntentInput = z.infer<typeof tradeIntentShape>;

function validateTradeIntent(input: TradeIntentInput, ctx: z.RefinementCtx): void {
  if (input.assetClass !== "option" && (input.quantity === undefined) === (input.notionalUsd === undefined)) {
    ctx.addIssue({ code: "custom", message: "exactly one of quantity or notionalUsd is required" });
  }
  if ((input.orderType === "limit" || input.orderType === "stop_limit") && !input.limitPrice) {
    ctx.addIssue({ code: "custom", path: ["limitPrice"], message: "is required for this order type" });
  }
  if ((input.orderType === "stop" || input.orderType === "stop_limit") && !input.stopPrice) {
    ctx.addIssue({ code: "custom", path: ["stopPrice"], message: "is required for this order type" });
  }
  if (input.assetClass !== "option" && input.notionalUsd && input.orderType !== "market") {
    ctx.addIssue({
      code: "custom",
      path: ["notionalUsd"],
      message: "dollar-notional orders require market order type",
    });
  }
}

export const tradeIntentInputSchema = tradeIntentShape.superRefine(validateTradeIntent);
/** Stored automation rules must reject fields they cannot execute. */
export const strictTradeIntentInputSchema = z.discriminatedUnion("assetClass", [
  equityOrderSchema.strict(), optionOrderSchema.strict(), cryptoOrderSchema.strict(),
]).superRefine(validateTradeIntent);

export type CanonicalTradeIntent = {
  assetClass: "equity" | "option" | "crypto";
  symbol: string | null;
  optionSymbol: string | null;
  currencyPairId: string | null;
  side: "buy" | "sell";
  quantity: string | null;
  notionalUsd: string | null;
  orderType: "market" | "limit" | "stop" | "stop_limit";
  limitPrice: string | null;
  stopPrice: string | null;
  timeInForce: "day" | "gtc";
  extendedHours: boolean;
};

export function canonicalTradeIntent(input: TradeIntentInput): CanonicalTradeIntent {
  const parsed = tradeIntentInputSchema.parse(input);
  if (parsed.assetClass === "option") {
    return {
      assetClass: "option",
      symbol: null,
      optionSymbol: parsed.optionSymbol.toUpperCase(),
      currencyPairId: null,
      side: parsed.side,
      quantity: normalizeDecimal(parsed.quantity),
      notionalUsd: null,
      orderType: parsed.orderType,
      limitPrice: normalizeDecimal(parsed.limitPrice),
      stopPrice: normalizeDecimal(parsed.stopPrice),
      timeInForce: parsed.timeInForce,
      extendedHours: parsed.extendedHours,
    };
  }
  if (parsed.assetClass === "crypto") {
    return {
      assetClass: "crypto",
      symbol: null,
      optionSymbol: null,
      currencyPairId: parsed.currencyPairId.toLowerCase(),
      side: parsed.side,
      quantity: normalizeDecimal(parsed.quantity),
      notionalUsd: normalizeDecimal(parsed.notionalUsd),
      orderType: parsed.orderType,
      limitPrice: normalizeDecimal(parsed.limitPrice),
      stopPrice: normalizeDecimal(parsed.stopPrice),
      timeInForce: parsed.timeInForce,
      extendedHours: false,
    };
  }
  return {
    assetClass: "equity",
    symbol: parsed.symbol,
    optionSymbol: null,
    currencyPairId: null,
    side: parsed.side,
    quantity: normalizeDecimal(parsed.quantity),
    notionalUsd: normalizeDecimal(parsed.notionalUsd),
    orderType: parsed.orderType,
    limitPrice: normalizeDecimal(parsed.limitPrice),
    stopPrice: normalizeDecimal(parsed.stopPrice),
    timeInForce: parsed.timeInForce,
    extendedHours: parsed.extendedHours,
  };
}

// ---------------------------------------------------------------------------
// Canonical hashing (§11.3, §11.6)
// ---------------------------------------------------------------------------
function stableJson(value: unknown): string {
  if (value === undefined) throw new TypeError("undefined is not valid canonical JSON");
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError("value is not valid canonical JSON");
  return encoded;
}

export function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

type PreviewApprovalBinding = {
  userId: string;
  robinhoodConnectionId: string;
  policyVersion: number;
  tradeIntent: CanonicalTradeIntent;
  preview: unknown;
  previewTimestamp: string;
  expiresAt: string;
};

export function previewApprovalHash(binding: PreviewApprovalBinding): string {
  return sha256Canonical(binding);
}

/** Deterministic UUID-shaped idempotency key for the single placement attempt (§11.4). */
export function makeExecutionIdempotencyKey(tradeIntentId: string, previewHash: string): string {
  const bytes = createHash("sha256")
    .update(stableJson({ namespace: "robinhood-placement-v1", tradeIntentId, previewHash }))
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function makeClientIntentKey(): string {
  return `intent_${randomUUID()}`;
}

export function formatUsd(value: string | Decimal): string {
  return new Decimal(value).toFixed(2);
}
