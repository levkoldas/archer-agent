import { D, quoteMid, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { rhjClient } from "../stock-tokens/rhj-client.js";
import { Collector, assertedEvidence, optionalState, prior } from "./collector.js";
export async function collectStockToken(context: AnalysisCollectorContext) {
  const c = new Collector("stock_token", context);
  if (!context.target.facets.includes("stock"))
    return c.result(context.target.issuerStatus === "unknown" ? "registry_unavailable" : "not_stock_token");
  try {
    const assetsResult = await context.readMemo.read("rhj:assets:v3", (signal) => rhjClient.getAssetsObservation({ signal }), context.signal),
      assets = assetsResult.observation.payload,
      asset = assets.find(
        (a) =>
          a.uid === context.target.assetUid &&
          a.deployments.some((d) => d.chainId === 4663 && d.address.toLowerCase() === context.target.addressLower),
      );
    if (!asset) return c.result("unresolved_identity");
    const ev = c.add(
      assertedEvidence(
        "rhj-stock",
        asset,
        "https://docs.robinhood.com/chain/stock-token-apis/",
        asset.generatedAt ?? null,
        assetsResult.observation.originObservedAt,
      ),
    );
    c.set("stock_token.identity.uid", asset.uid, ev);
    c.set("stock_token.identity.status", asset.status, ev);
    c.set("stock_token.identity.rawStatus", asset.rawStatus ?? asset.status, ev);
    if (asset.tradingCapabilities)
      c.set(
        "stock_token.trading.capabilities",
        asset.tradingCapabilities.slice(0, 64).map((v) => `${v.capability}: ${String(v.value ?? "unknown")}`),
        ev,
      );
    const currentRaw = await optionalState(context, "function uiMultiplier() view returns (uint256)"),
      pendingRaw = await optionalState(context, "function newUIMultiplier() view returns (uint256)"),
      effectiveAt = await optionalState(context, "function effectiveAt() view returns (uint256)");
    const state = c.state({ currentRaw, pendingRaw, effectiveAt }, "multiplier");
    let multiplier: string | null = null;
    if (typeof currentRaw === "bigint") {
      multiplier = new D(currentRaw.toString()).div("1000000000000000000").toFixed();
      c.set("identity.standard.scaledUi", true, state, {
        flags: ["Recognized stock multiplier getter; one effective multiplier applied"],
      });
      c.set("stock_token.multiplier.currentRaw", currentRaw.toString(), state);
      c.set("stock_token.multiplier.current", multiplier, state);
    } else if (asset.currentMultiplier && /^\d+(\.\d+)?$/.test(asset.currentMultiplier)) {
      multiplier = asset.currentMultiplier;
      c.set("stock_token.multiplier.current", multiplier, ev, { flags: ["REST decimal ratio; not fixed-point raw"] });
    }
    if (typeof pendingRaw === "bigint" && pendingRaw > 0n) {
      c.set("stock_token.multiplier.pendingRaw", pendingRaw.toString(), state);
      c.set("stock_token.multiplier.pending", new D(pendingRaw.toString()).div("1000000000000000000").toFixed(), state);
    } else if (asset.pendingMultiplier) c.set("stock_token.multiplier.pending", asset.pendingMultiplier, ev);
    if (typeof effectiveAt === "bigint" && effectiveAt > 0n && effectiveAt < 100000000000n)
      c.set("stock_token.multiplier.effectiveAt", new Date(Number(effectiveAt) * 1000).toISOString(), state);
    else if (asset.pendingMultiplierEffectiveAt)
      c.set("stock_token.multiplier.effectiveAt", asset.pendingMultiplierEffectiveAt, ev);
    const supply = prior(context, "supply.current.totalTokens");
    if (typeof supply === "string" && multiplier)
      c.set("stock_token.multiplier.shareEquivalentSupply", new D(supply).mul(multiplier).toFixed(), [ev, state]);
    if (typeof supply === "string" && typeof pendingRaw === "bigint" && pendingRaw > 0n)
      c.set(
        "stock_token.multiplier.scenarioShareEquivalentSupply",
        new D(supply).mul(pendingRaw.toString()).div("1000000000000000000").toFixed(),
        state,
        { flags: ["scheduled scenario; unchanged raw token quantity; not a mint or wallet dividend"] },
      );
    if (context.target.onchainIdentity === "verified") {
      try {
        const quoteResult = await rhjClient.getPriceObservation(asset.symbol, { signal: context.signal, deployment: { chainId: 4663, tokenAddress: context.target.addressLower } }),
          quote = quoteResult.observation.payload,
          qev = c.add(
            assertedEvidence(
              "rhj-price",
              quote,
              "https://docs.robinhood.com/chain/stock-token-apis/",
              quote.generatedAt ?? null,
              quoteResult.observation.originObservedAt,
            ),
          );
        if (quote.isTradingHalt !== undefined) c.set("stock_token.trading.halted", quote.isTradingHalt, qev);
        if (quote.currency === "USD" && quote.bid && quote.ask) {
          const mid = quoteMid(quote.bid, quote.ask);
          if (mid) {
            c.set("market.prices.underlyingBid", quote.bid, qev, { basis: "USD_per_underlying_share" });
            c.set("market.prices.underlyingAsk", quote.ask, qev, { basis: "USD_per_underlying_share" });
            c.set("market.prices.underlyingMid", mid.mid, qev, { basis: "USD_per_underlying_share" });
            c.set("market.prices.spreadBps", mid.spreadBps, qev);
            if (multiplier && new D(multiplier).gt(0))
              c.set("market.prices.tokenReferenceUsd", new D(mid.mid).mul(multiplier).toFixed(), [qev, state], {
                basis: "USD_per_token; underlying_mid_times_current_multiplier",
                flags: quote.isTradingHalt ? ["underlying_halted; not_live_executable_reference"] : [],
              });
          }
        }
      } catch (error) {
        c.fail(error, "stock_token.trading");
      }
    }
    const actionResult = await rhjClient.getCorporateActionsObservation({ signal: context.signal });
    const actions = actionResult.observation.payload.filter((a) =>
      a.deployments.some((d) => d.chainId === 4663 && d.contractAddress.toLowerCase() === context.target.addressLower),
    );
    const aev = c.add(assertedEvidence("rhj-actions", actions, "https://docs.robinhood.com/chain/stock-token-apis/", null, actionResult.observation.originObservedAt));
    c.set("stock_token.corporateActions.count", String(actions.length), aev);
    c.set("stock_token.corporateActions.types", [...new Set(actions.map((a) => a.type))].slice(0, 64), aev);
    for (const action of actions.slice(0, 100))
      c.rows.push({
        kind: "corporate_action",
        id: action.id,
        type: action.type,
        rawType: action.rawType ?? action.type,
        status: action.rawStatus ?? action.status ?? null,
        processDate: action.effectiveAt ?? null,
        deployments: action.deployments,
        details: Object.entries(action.details ?? {})
          .slice(0, 40)
          .map(([field, value]) => ({ field: field.slice(0, 100), value: JSON.stringify(value).slice(0, 500) })),
        evidenceIds: [aev.id],
      });
  } catch (error) {
    c.fail(error);
  }
  return c.result("unverified_document");
}
