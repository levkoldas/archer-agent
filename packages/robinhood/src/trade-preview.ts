import { Decimal } from "decimal.js";
import { z } from "zod";

/**
 * Application-owned preview normalization (§10.7, §11.4). Raw MCP review
 * payloads become versioned domain previews with an estimated notional,
 * warnings and the buying-power context needed by deterministic policy.
 */

export const normalizedPreviewSchema = z.object({
  estimatedNotionalUsd: z.string(),
  estimatedPrice: z.string().optional(),
  estimatedFeesUsd: z.string().optional(),
  buyingPowerUsd: z.string().optional(),
  warnings: z.array(z.string()).default([]),
  raw: z.unknown(),
});
export type NormalizedPreview = z.infer<typeof normalizedPreviewSchema>;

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

function collectWarnings(root: unknown): string[] {
  const warnings = new Set<string>();
  const queue: unknown[] = [root];
  while (queue.length > 0) {
    const value = queue.shift();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      queue.push(...(value as unknown[]));
      continue;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (/warning|alert/i.test(key)) {
        if (typeof child === "string" && child.trim()) warnings.add(child.trim());
        if (Array.isArray(child)) {
          for (const item of child) {
            if (typeof item === "string" && item.trim()) warnings.add(item.trim());
            else if (item && typeof item === "object") {
              const message = firstString(item, ["message", "detail", "description", "title"]);
              if (message) warnings.add(message);
            }
          }
        }
      }
      if (child && typeof child === "object") queue.push(child);
    }
  }
  return [...warnings];
}

type PreviewContext = {
  quantity: string | null;
  notionalUsd: string | null;
  limitPrice: string | null;
  buyingPowerUsd: string;
};

/**
 * Derive the normalized preview from the raw Robinhood review result. Falls
 * back to the intent's own terms only when Robinhood did not return an
 * estimate, and always records an explicit unknown rather than guessing.
 */
export function normalizePreview(intent: PreviewContext, raw: unknown): NormalizedPreview {
  const estimatedPrice =
    firstString(raw, ["estimated_price", "price", "ask_price", "bid_price", "last_trade_price", "mark_price"]) ??
    intent.limitPrice ??
    undefined;
  let estimatedNotionalUsd =
    firstString(raw, [
      "estimated_notional",
      "estimated_total",
      "estimated_cost",
      "total_cost",
      "notional",
      "dollar_amount",
    ]) ??
    intent.notionalUsd ??
    undefined;
  if (!estimatedNotionalUsd && intent.quantity && estimatedPrice) {
    estimatedNotionalUsd = new Decimal(intent.quantity).mul(estimatedPrice).toFixed();
  }
  if (!estimatedNotionalUsd)
    throw new Error("Robinhood review did not provide enough information to derive an estimated notional");
  const estimatedFeesUsd = firstString(raw, ["estimated_fees", "fees", "regulatory_fees", "transaction_fees"]);
  return {
    estimatedNotionalUsd: new Decimal(estimatedNotionalUsd).abs().toFixed(),
    ...(estimatedPrice ? { estimatedPrice: new Decimal(estimatedPrice).toFixed() } : {}),
    buyingPowerUsd: new Decimal(intent.buyingPowerUsd).toFixed(),
    ...(estimatedFeesUsd ? { estimatedFeesUsd: new Decimal(estimatedFeesUsd).abs().toFixed() } : {}),
    warnings: collectWarnings(raw),
    raw,
  };
}

