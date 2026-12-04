import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { analysisDecimalSchema } from "@robinhood-agent/shared";
import { D, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { analysisHttp, AnalysisProviderError } from "./http.js";
import type { AnalysisSourceRegistry } from "./source-registry.js";
import type { Collector } from "./collector.js";
const number = z.union([analysisDecimalSchema, z.number().finite()]).transform((v) => new D(v).toFixed());
const detail = z.object({
  market_id: z.number().int(),
  symbol: z.string(),
  status: z.string(),
  market_type: z.string(),
  mark_price: number.optional(),
  index_price: number.optional(),
  open_interest: number.optional(),
  taker_fee: analysisDecimalSchema.optional(),
  maintenance_margin_fraction: z.number().int().optional(),
  min_initial_margin_fraction: z.number().int().optional(),
  closeout_margin_fraction: z.number().int().optional(),
});
const order = z.object({ price: analysisDecimalSchema, remaining_base_amount: analysisDecimalSchema });
/** Public native Lighter API only. Identity is supplied by a reviewed network/market/exposure binding. */
export async function collectLighterAnalysis(
  context: AnalysisCollectorContext,
  c: Collector,
  binding: NonNullable<AnalysisSourceRegistry["assets"][number]["lighter"]>,
) {
  const env = getEnv();
  if (binding.network !== env.LIGHTER_NETWORK) throw new AnalysisProviderError("unverified_binding", "lighter");
  const base = env.LIGHTER_API_URL;
  if (!base) throw new AnalysisProviderError("provider_not_configured", "lighter");
  const id = z.string().regex(/^\d+$/).parse(binding.marketId),
    request = <T>(path: string, schema: z.ZodType<T>) =>
      analysisHttp({
        provider: "lighter",
        url: new URL(path, base),
        schema,
        signal: context.signal,
        rate: 2,
        cacheSeconds: 15,
        sourceKind: "market_provider",
      });
  const result = await request(
    `/api/v1/orderBookDetails?market_id=${id}&filter=perp`,
    z.object({ code: z.literal(200), order_book_details: z.array(detail).max(1000) }),
  );
  const market = result.value.order_book_details.find((m) => String(m.market_id) === id);
  if (!market) throw new AnalysisProviderError("unsupported_market", "lighter");
  const ev = c.add(result.evidence),
    basis = `lighter:${binding.network}:${id};USD_per_${binding.exposure}`,
    options = { basis, flags: ["public venue observation; source timestamp unknown; not Robinhood L2 block state"] };
  c.set("defi.derivatives.market", id, ev, options);
  c.set("defi.derivatives.domain", binding.network, ev, options);
  for (const [field, id] of [
    ["mark_price", "mark"],
    ["index_price", "index"],
  ] as const)
    if (market[field] && new D(market[field]).gt(0)) c.set(`defi.derivatives.${id}`, market[field], ev, options);
  if (market.mark_price && market.index_price && new D(market.index_price).gt(0))
    c.set(
      "defi.derivatives.basisPct",
      new D(market.mark_price).div(market.index_price).minus(1).mul(100).toFixed(),
      ev,
      options,
    );
  if (market.open_interest !== undefined)
    c.set("defi.derivatives.openInterest", market.open_interest, ev, {
      ...options,
      flags: ["venue reported open interest; provider numeric precision"],
    });
  const margins = ["maintenance_margin_fraction", "min_initial_margin_fraction", "closeout_margin_fraction"] as const;
  const observed = margins
    .filter((key) => market[key] !== undefined)
    .map((key) => `${key}: ${market[key]} (raw venue margin units)`);
  if (observed.length) c.set("defi.derivatives.liquidationParameters", observed, ev, options);
  const rates = await request(
      "/api/v1/funding-rates",
      z.object({
        code: z.literal(200),
        funding_rates: z.array(z.object({ market_id: z.number().int(), exchange: z.string(), rate: number })).max(5000),
      }),
    ),
    rev = c.add(rates.evidence),
    rate = rates.value.funding_rates.find((r) => String(r.market_id) === id && r.exchange.toLowerCase() === "lighter");
  if (rate)
    c.set("defi.derivatives.fundingRatePct", new D(rate.rate).mul(100).toFixed(), rev, {
      ...options,
      flags: ["cross-venue REST funding observation; not a live rate; interval requires reviewed mapping"],
    });
  if (binding.fundingIntervalSeconds)
    c.set("defi.derivatives.fundingIntervalSeconds", String(binding.fundingIntervalSeconds), ev, {
      ...options,
      flags: ["interval from reviewed venue mapping"],
    });
  const book = await request(
      `/api/v1/orderBookOrders?market_id=${id}&limit=100`,
      z.object({ code: z.literal(200), asks: z.array(order).max(100), bids: z.array(order).max(100) }),
    ),
    bev = c.add(book.evidence);
  for (const [side, rows] of [
    ["buy", book.value.asks],
    ["sell", book.value.bids],
  ] as const) {
    const levels = rows
      .filter((r) => new D(r.price).gt(0) && new D(r.remaining_base_amount).gt(0))
      .sort((a, b) => new D(a.price).cmp(b.price) * (side === "buy" ? 1 : -1));
    const best = levels[0];
    if (!best) continue;
    c.set(`market.prices.orderbook${side === "buy" ? "Ask" : "Bid"}`, best.price, bev, options);
    for (const notional of ["100", "1000", "10000"]) {
      let remaining = new D(notional),
        quantity = new D(0),
        cost = new D(0);
      for (const level of levels) {
        const amount = D.min(new D(level.remaining_base_amount), remaining.div(level.price));
        quantity = quantity.plus(amount);
        const value = amount.mul(level.price);
        cost = cost.plus(value);
        remaining = remaining.minus(value);
        if (remaining.lte("0.000000000001")) break;
      }
      if (remaining.gt("0.000000000001") || quantity.eq(0)) continue;
      const effective = cost.div(quantity);
      c.rows.push({
        kind: "depth",
        poolId: `lighter-${binding.network}-${id}`,
        side,
        notionalUsd: notional,
        inputQuantity: side === "buy" ? cost.toFixed() : quantity.toFixed(),
        outputQuantity: side === "buy" ? quantity.toFixed() : cost.toFixed(),
        effectivePriceUsd: effective.toFixed(),
        impactPct: effective.div(best.price).minus(1).abs().mul(100).toFixed(),
        quoteType: "indicative_orderbook",
        observedAt: bev.observedAt,
        feesIncluded: false,
        gasUsd: null,
        conditions: [
          `Exposure is ${binding.exposure}; indicative displayed depth; market ${market.status}`,
          "Fees, funding, margin, slippage and execution eligibility are separate",
        ],
        evidenceIds: [bev.id, ev.id],
      });
    }
  }
}
