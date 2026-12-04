import { z } from "zod";
import { D, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { dexScreenerClient } from "../dexscreener/client.js";
import { Collector, assertedEvidence, prior } from "./collector.js";
import { analysisHttp } from "./http.js";
export async function collectMarkets(context: AnalysisCollectorContext) {
  const c = new Collector("market", context);
  try {
    const { observation } = await dexScreenerClient.getTokenPairsObservation("robinhood", context.target.address as `0x${string}`, { signal: context.signal });
    const response = observation.payload;
    const pairs = [
      ...new Map(
        response
          .filter(
            (p) =>
              p.chainId === "robinhood" &&
              [p.baseToken.address, p.quoteToken.address].some((a) => a.toLowerCase() === context.target.addressLower),
          )
          .map((p) => [p.pairAddress.toLowerCase(), p]),
      ).values(),
    ].slice(0, 100);
    const ev = c.add(
      assertedEvidence(
        "dexscreener",
        pairs,
        `https://api.dexscreener.com/token-pairs/v1/robinhood/${context.target.address}`,
        null,
        observation.originObservedAt,
      ),
    );
    ev.sourceKind = "market_provider";
    ev.coverage.observations = pairs.length;
    ev.coverage.policy = "provider current observations; rolling volume is never summed across snapshots";
    for (const pair of pairs) {
      if (!/^0x[\da-fA-F]{40}$/.test(pair.baseToken.address) || !/^0x[\da-fA-F]{40}$/.test(pair.quoteToken.address))
        continue;
      const base = pair.baseToken.address.toLowerCase() === context.target.addressLower;
      const price =
        pair.priceUsd && new D(pair.priceUsd).gt(0)
          ? base
            ? new D(pair.priceUsd).toFixed()
            : pair.priceNative && new D(pair.priceNative).gt(0)
              ? new D(pair.priceUsd).div(pair.priceNative).toFixed()
              : null
          : null;
      c.rows.push({
        kind: "pool",
        id: `dexscreener-robinhood-${pair.pairAddress.toLowerCase()}`,
        provider: "dexscreener",
        protocol: pair.dexId ?? "unknown",
        poolType: pair.labels?.includes("v4")
          ? "v4"
          : pair.labels?.includes("v3")
            ? "v3"
            : pair.labels?.includes("v2")
              ? "v2"
              : "unknown",
        address: pair.pairAddress,
        manager: null,
        token0: pair.baseToken.address,
        token1: pair.quoteToken.address,
        targetIsBase: base,
        priceUsd: price,
        liquidityUsd: pair.liquidity?.usd != null ? new D(pair.liquidity.usd).toFixed() : null,
        volume24hUsd: pair.volume?.["h24"] != null ? new D(pair.volume["h24"]).toFixed() : null,
        buys24h: (base ? pair.txns?.["h24"]?.buys : pair.txns?.["h24"]?.sells) ?? null,
        sells24h: (base ? pair.txns?.["h24"]?.sells : pair.txns?.["h24"]?.buys) ?? null,
        createdAt: pair.pairCreatedAt ? new Date(pair.pairCreatedAt).toISOString() : null,
        observedAt: ev.observedAt,
        verified: false,
        feePips: null,
        hook: null,
        qualityFlags: [
          "provider_json_numbers_have_binary64_precision",
          "pool_deployment_unverified",
          ...(base
            ? []
            : ["target_is_quote; USD_per_target=base_USD/quote_units_per_base; source orientation explicit"]),
        ],
        evidenceIds: [ev.id],
      });
    }
    const selected = pairs
      .filter(
        (p) =>
          p.priceUsd &&
          new D(p.priceUsd).gt(0) &&
          (p.baseToken.address.toLowerCase() === context.target.addressLower ||
            (p.priceNative && new D(p.priceNative).gt(0))),
      )
      .sort(
        (a, b) => new D(b.liquidity?.usd ?? 0).cmp(a.liquidity?.usd ?? 0) || a.pairAddress.localeCompare(b.pairAddress),
      )[0];
    if (selected?.priceUsd) {
      const targetIsBase = selected.baseToken.address.toLowerCase() === context.target.addressLower;
      const targetPrice = targetIsBase ? new D(selected.priceUsd) : new D(selected.priceUsd).div(selected.priceNative!);
      c.set("market.prices.dexUsd", targetPrice.toFixed(), ev, {
        basis: `token_usd:${selected.pairAddress}`,
        flags: ["observed_provider_price; not_executable_for_entire_supply"],
      });
      for (const window of ["m5", "h1", "h6", "h24"] as const)
        if (targetIsBase && selected.priceChange?.[window] != null)
          c.set(`market.returns.${window}`, new D(selected.priceChange[window]).toFixed(), ev, {
            basis: `${selected.pairAddress}:vendor_rolling_${window}`,
            flags: ["provider_json_number_precision"],
          });
      for (const [key, id] of [
        ["marketCap", "vendorMarketCapUsd"],
        ["fdv", "vendorFdvUsd"],
      ] as const)
        if (targetIsBase && selected[key] != null)
          c.set(`market.valuation.${id}`, new D(selected[key]).toFixed(), ev, {
            flags: ["vendor_reported_supply_basis; provider_json_number_precision"],
          });
      if (selected.volume?.["h24"] != null)
        c.set("market.activity.volume24hUsd", new D(selected.volume["h24"]).toFixed(), ev, {
          basis: `${selected.pairAddress}:rolling_24h_USD`,
        });
      if (selected.txns?.["h24"]?.buys !== undefined)
        c.set(
          "market.activity.buys24h",
          String(targetIsBase ? selected.txns["h24"].buys : selected.txns["h24"].sells),
          ev,
        );
      if (selected.txns?.["h24"]?.sells !== undefined)
        c.set(
          "market.activity.sells24h",
          String(targetIsBase ? selected.txns["h24"].sells : selected.txns["h24"].buys),
          ev,
        );
      const supply = prior(context, "supply.current.totalTokens");
      if (typeof supply === "string")
        c.set("market.valuation.totalSupplyValueUsd", new D(supply).mul(selected.priceUsd).toFixed(), ev, {
          flags: ["total_supply_value_not_circulating_market_cap; liquidity_limits_apply"],
        });
    } else c.missing("market.prices.dexUsd", pairs.length ? "incompatible_price_basis" : "no_observed_pool");
  } catch (error) {
    c.fail(error);
  }
  return c.result("no_reference_price");
}
export async function collectPromotions(context: AnalysisCollectorContext, collector: Collector) {
  const result = await analysisHttp({
    provider: "dexscreener",
    bucket: "promotions",
    rate: 1,
    url: new URL(`https://api.dexscreener.com/orders/v1/robinhood/${context.target.address}`),
    schema: z
      .array(z.object({ type: z.string(), status: z.string(), paymentTimestamp: z.number().optional() }))
      .max(100),
    signal: context.signal,
    cacheSeconds: 300,
    sourceKind: "market_provider",
  });
  const ev = collector.add(result.evidence);
  collector.set("context.promotion.paidOrders", String(result.value.length), ev, {
    flags: ["paid promotion records are separate from organic demand"],
  });
}
