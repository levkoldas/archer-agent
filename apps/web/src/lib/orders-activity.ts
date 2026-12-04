import type { listTradeActivity } from "@robinhood-agent/trade-service";

/**
 * Durable order/intent activity row as exposed to the UI (§16.1). Shared by
 * the `/api/orders` route handler and the Server Component prefetch on the
 * orders page so both produce byte-identical shapes. Timestamps are ISO
 * strings so the prefetched data serializes identically through RSC and JSON.
 */
export type Activity = {
  id: string;
  symbol: string;
  assetClass: string;
  side: string;
  quantity: string | null;
  notionalUsd: string | null;
  orderType: string;
  limitPrice: string | null;
  status: string;
  source: string;
  robinhoodOrderId: string | null;
  previewedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type TradeRow = Awaited<ReturnType<typeof listTradeActivity>>[number];

export function toActivityRow(row: TradeRow): Activity {
  return {
    id: row.id,
    symbol: row.symbol,
    assetClass: row.assetClass,
    side: row.side,
    quantity: row.quantity,
    notionalUsd: row.notionalUsd,
    orderType: row.orderType,
    limitPrice: row.limitPrice,
    status: row.status,
    source: row.source,
    robinhoodOrderId: row.robinhoodOrderId,
    previewedAt: row.previewedAt ? new Date(row.previewedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
