import { z } from "zod";

/**
 * Versioned domain schemas for normalized Robinhood MCP results (§10.7).
 * UI and policy code depend on these shapes, never on the raw MCP response.
 */

export const decimalStringSchema = z.string().refine((value) => {
  if (value === "") return false;
  return !Number.isNaN(Number(value));
}, "must be a numeric string");

export const OhlcvPointSchema = z.object({
  time: z.coerce.number().int(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().default(0),
});
export type OhlcvPoint = z.infer<typeof OhlcvPointSchema>;

export const CandleSchema = z.object({
  begins_at: z.string(),
  open_price: z.string(),
  high_price: z.string(),
  low_price: z.string(),
  close_price: z.string(),
  volume: z.string().optional(),
});
export const WatchlistSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  ownerType: z.string().min(1),
  allowedObjectTypes: z.array(z.string()),
});
export type Watchlist = z.infer<typeof WatchlistSchema>;

export const WatchlistItemSchema = z.object({
  key: z.string().min(1),
  symbol: z.string(),
  type: z.string().min(1),
});
export type WatchlistItem = z.infer<typeof WatchlistItemSchema>;

export const ScanSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
export type Scan = z.infer<typeof ScanSchema>;

const scanFilterAtom = z.string().trim().min(1).max(200)
  .refine((value) => value.isWellFormed() && !value.includes("\0"));
export const ScanFilterSchema = z.strictObject({
  filter_type: scanFilterAtom,
  predicate: scanFilterAtom,
  values: z.array(scanFilterAtom).min(1).max(100),
  interval: scanFilterAtom.optional(),
  length: z.number().int().positive().optional(),
  plot: scanFilterAtom.optional(),
});
export type ScanFilter = z.infer<typeof ScanFilterSchema>;

export const ScannerFilterSpecSchema = z.object({
  filter_type: scanFilterAtom,
  display_name: z.string().min(1),
  value_type: z.string(),
  unit_type: z.string(),
  supported_predicates: z.array(z.string()),
  supported_intervals: z.array(z.string()),
  supported_lengths: z.array(z.number().int()),
  supported_plots: z.array(z.string()),
  options: z.array(z.string()),
});
export type ScannerFilterSpec = z.infer<typeof ScannerFilterSpecSchema>;

export type ScanResult = z.infer<typeof ScanResultSchema>;
export const ScanResultSchema = z.object({
  scan_id: z.string().min(1),
  scan_title: z.string().min(1),
  total_items: z.number().int().nonnegative(),
  results: z.array(z.object({
    ticker: z.string(),
    instrument_id: z.string().min(1),
    columns: z.record(z.string(), z.string()),
  })).nullable().transform((rows) => rows ?? []),
});

export const TradePreviewSchema = z.object({
  estimatedNotionalUsd: z.string(),
  estimatedPrice: z.string().optional(),
  estimatedFeesUsd: z.string().optional(),
  buyingPowerUsd: z.string().optional(),
  warnings: z.array(z.string()).default([]),
  raw: z.unknown(),
});
export type TradePreview = z.infer<typeof TradePreviewSchema>;
