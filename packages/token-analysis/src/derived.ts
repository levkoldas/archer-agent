import type { AnalysisEvidence, AnalysisRow, AnalysisAnchor } from "@robinhood-agent/shared";
import type { AnalysisMetricEngine } from "./engine.js";
import { D } from "./math.js";
export function deriveAnalysisMetrics(
  engine: AnalysisMetricEngine,
  rows: AnalysisRow[],
  evidence: AnalysisEvidence[],
  anchor: AnalysisAnchor | null,
) {
  const metric = (id: string) => engine.metrics.get(id),
    value = (id: string) => {
      const m = metric(id);
      return m && "value" in m ? m.value : null;
    };
  const number = (id: string) => {
    const v = value(id);
    return typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? new D(v) : null;
  };
  const sources = (ids: string[]) => evidence.filter((e) => ids.includes(e.id));
  const derive = (
    id: string,
    value: string | boolean | string[],
    inputs: string[],
    flags: string[] = [],
    partial = false,
  ) =>
    engine.set(id, value, sources(inputs.flatMap((i) => metric(i)?.evidenceIds ?? [])), {
      inputs,
      flags,
      ...(partial ? { partial: "incomplete_history" as const } : {}),
    });
  const supply = number("supply.current.totalTokens"),
    dex = number("market.prices.dexUsd"),
    reference = number("market.prices.tokenReferenceUsd");
  if (supply && dex)
    for (const id of ["supply.current.totalSupplyValueUsd", "market.valuation.totalSupplyValueUsd"])
      derive(
        id,
        supply.mul(dex).toFixed(),
        ["supply.current.totalTokens", "market.prices.dexUsd"],
        ["total supply × observed token price; not circulating market cap"],
      );
  const cap = number("supply.current.capRaw");
  if (cap && dex && engine.target.decimals !== null)
    for (const id of ["supply.current.fdvUsd", "market.valuation.fdvUsd"])
      derive(
        id,
        cap.div(new D(10).pow(engine.target.decimals)).mul(dex).toFixed(),
        ["supply.current.capRaw", "market.prices.dexUsd"],
        ["getter cap; enforcement may be unrecognized"],
        metric("supply.current.capRaw")?.availability === "partial",
      );
  const circ = number("supply.current.circulatingTokens");
  if (circ && dex)
    derive(
      "market.valuation.circulatingMarketCapUsd",
      circ.mul(dex).toFixed(),
      ["supply.current.circulatingTokens", "market.prices.dexUsd"],
      ["circulating methodology inherited from supply source"],
    );
  if (dex && reference?.gt(0)) {
    const a = metric("market.prices.dexUsd"),
      b = metric("market.prices.tokenReferenceUsd");
    if (
      a?.asOf &&
      b?.asOf &&
      Math.abs(Date.parse(a.asOf) - Date.parse(b.asOf)) <= 60000 &&
      a.freshness === "fresh" &&
      b.freshness === "fresh" &&
      !b.qualityFlags.some((f) => f.includes("halted"))
    )
      derive(
        "market.prices.premiumPct",
        dex.div(reference).minus(1).mul(100).toFixed(),
        ["market.prices.dexUsd", "market.prices.tokenReferenceUsd"],
        ["observations within 60 seconds; not an arbitrage quote"],
      );
    else engine.missing("market.prices.premiumPct", "incompatible_timestamps");
  }
  const peg = number("defi.stablecoin.target");
  if (dex && peg?.gt(0) && value("defi.stablecoin.pegCurrency") === "USD") {
    for (const id of ["defi.stablecoin.deviationPct", "market.prices.pegDeviationPct"])
      derive(id, dex.div(peg).minus(1).mul(100).toFixed(), [
        "market.prices.dexUsd",
        "defi.stablecoin.target",
        "defi.stablecoin.pegCurrency",
      ]);
  }
  const pools = rows.filter((r) => r.kind === "pool");
  for (const holder of rows.filter((r) => r.kind === "holder")) {
    const pool = pools.find((p) => p.verified && p.address.toLowerCase() === holder.address.toLowerCase());
    const related = rows.find(
      (r) =>
        r.kind === "relation" &&
        r.verified &&
        r.to.toLowerCase() === holder.address.toLowerCase() &&
        ["treasury", "vesting_wallet", "bridge_escrow"].includes(r.relationship),
    );
    if (pool) {
      holder.classification = "pool";
      holder.confidence = "direct";
      holder.evidenceIds = [...new Set([...holder.evidenceIds, ...pool.evidenceIds])].slice(0, 10);
    } else if (related?.kind === "relation") {
      holder.classification =
        related.relationship === "treasury"
          ? "treasury"
          : related.relationship === "vesting_wallet"
            ? "vesting"
            : "bridge";
      holder.confidence = "direct";
      holder.evidenceIds = [...new Set([...holder.evidenceIds, ...related.evidenceIds])].slice(0, 10);
    }
  }
  const classified = rows.filter((r) => r.kind === "holder"),
    excluded = classified.filter(
      (r) => r.confidence === "direct" && ["pool", "bridge", "burn"].includes(r.classification),
    ),
    totalRaw = number("supply.current.totalRaw");
  if (excluded.length && totalRaw?.gt(0))
    engine.set(
      "holders.concentration.excludedSharePct",
      excluded
        .reduce((n, h) => n.plus(h.balanceRaw), new D(0))
        .div(totalRaw)
        .mul(100)
        .toFixed(),
      sources(excluded.flatMap((h) => h.evidenceIds)),
      {
        partial: "pagination_incomplete",
        flags: ["Observed attested pool/bridge/burn balances over raw total supply; not an assertion of free float"],
      },
    );
  if (classified.length)
    engine.set(
      "holders.classes.counts",
      [...new Set(classified.map((h) => h.classification))].map(
        (kind) => `${kind}: ${classified.filter((h) => h.classification === kind).length}`,
      ),
      sources(classified.flatMap((h) => h.evidenceIds)),
      { partial: "pagination_incomplete" },
    );

  const priced = pools.filter((p) => p.priceUsd && new D(p.priceUsd).gt(0));
  if (priced.length >= 2)
    engine.set(
      "market.prices.dispersionPct",
      D.max(...priced.map((p) => p.priceUsd!))
        .div(D.min(...priced.map((p) => p.priceUsd!)))
        .minus(1)
        .mul(100)
        .toFixed(),
      sources(priced.flatMap((p) => p.evidenceIds)),
      { flags: ["cross-venue observed range; provider timestamp precision"] },
    );
  if (pools.some((p) => p.createdAt)) {
    const oldest = pools
      .map((p) => p.createdAt)
      .filter((t): t is string => Boolean(t))
      .sort()[0]!;
    engine.set(
      "liquidity.markets.poolAgeSeconds",
      String(Math.max(0, Math.floor((Date.parse(engine.now) - Date.parse(oldest)) / 1000))),
      sources(pools.flatMap((p) => p.evidenceIds)),
      { flags: ["oldest discovered pool; not necessarily first pool"] },
    );
  }
  const events = rows.filter((r) => r.kind === "event").filter((r) => r.canonical),
    eventEvidence = sources(events.flatMap((e) => e.evidenceIds));
  if (eventEvidence.length) {
    const options = {
      partial: "incomplete_history" as const,
      flags: ["observed canonical standard events; bounded window; no completeness assertion"],
    };
    const mint = events.filter((e) => e.eventType === "mint"),
      burn = events.filter((e) => e.eventType === "burn");
    const sum = (values: typeof events) => values.reduce((s, e) => s.plus(e.amountRaw ?? 0), new D(0));
    for (const [prefix, values] of [
      ["mint", mint],
      ["burn", burn],
    ] as const) {
      engine.set(`supply.history.${prefix}Raw`, sum(values).toFixed(), eventEvidence, options);
      engine.set(`supply.history.${prefix}Count`, String(values.length), eventEvidence, options);
    }
    engine.set("supply.history.netIssuance", sum(mint).minus(sum(burn)).toFixed(), eventEvidence, {
      ...options,
      basis: "observed_raw_mint_minus_burn; not proof of supply reconciliation",
    });
    const ordered = events.map((e) => e.timestamp).sort(),
      elapsed = ordered.length > 1 ? (Date.parse(ordered.at(-1)!) - Date.parse(ordered[0]!)) / 1000 : 0;
    if (elapsed > 0)
      engine.set("supply.emissions.observedRate", sum(mint).minus(sum(burn)).div(elapsed).toFixed(), eventEvidence, {
        ...options,
        basis: "observed net raw issuance per second between first/last indexed event; not projected emissions",
      });
    const anchoredSupply = number("supply.current.totalRaw");
    if (anchoredSupply?.gt(0))
      engine.set(
        "supply.emissions.dilutionPct",
        sum(mint).minus(sum(burn)).div(anchoredSupply).mul(100).toFixed(),
        eventEvidence,
        { ...options, basis: "observed net issuance / current anchored supply; bounded event window" },
      );
    if (burn.length)
      engine.set(
        "supply.emissions.burnMechanism",
        "Transfer events to zero address observed; custom burn mechanisms and transfer-to-dead addresses require separate evidence",
        eventEvidence,
        options,
      );
    const transfers = events.filter((e) => e.eventType === "transfer" && e.from !== e.to && e.amountRaw !== "0");
    engine.set(
      "holders.population.activeCount",
      String(new Set(transfers.flatMap((e) => [e.from, e.to]).filter(Boolean)).size),
      eventEvidence,
      options,
    );
    const deployer = value("identity.contract.creator");
    if (typeof deployer === "string")
      engine.set(
        "holders.flows.deployerOutflowRaw",
        sum(transfers.filter((e) => e.from?.toLowerCase() === deployer.toLowerCase())).toFixed(),
        eventEvidence,
        options,
      );
    const byRecipient = new Map<string, string>(),
      shared = new Map<string, Set<string>>(),
      synchronized = new Map<string, string[]>();
    for (const e of transfers) {
      if (e.to && !byRecipient.has(e.to)) byRecipient.set(e.to, e.timestamp);
      if (e.from && e.to) {
        const receivers = shared.get(e.from) ?? new Set<string>();
        receivers.add(e.to);
        shared.set(e.from, receivers);
        const key = `${e.from}:${Math.floor(Date.parse(e.timestamp) / 300000)}:${e.amountRaw}`;
        synchronized.set(key, [...(synchronized.get(key) ?? []), e.to]);
      }
    }
    engine.set(
      "holders.cohorts.firstObserved",
      [...byRecipient].slice(0, 64).map(([a, t]) => `${a}: first observed receipt ${t}`),
      eventEvidence,
      options,
    );
    engine.set(
      "holders.clusters.sharedFunding",
      [...shared]
        .filter(([, to]) => to.size >= 3)
        .slice(0, 20)
        .map(
          ([from, to]) =>
            `${from} sent this token to ${to.size} observed recipients; shared token distribution, not native funding or common ownership`,
        ),
      eventEvidence,
      {
        ...options,
        flags: ["heuristic_v1; three recipients; airdrops, exchanges and routing are alternative explanations"],
      },
    );
    engine.set(
      "holders.clusters.synchronizedFlows",
      [...synchronized]
        .filter(([, to]) => new Set(to).size >= 3)
        .slice(0, 20)
        .map(
          ([key, to]) => `${key}: ${new Set(to).size} recipients with equal raw amounts within a five-minute bucket`,
        ),
      eventEvidence,
      { ...options, flags: ["heuristic_v1; batched distribution is not proof of insider ownership"] },
    );
    const totalRaw = number("supply.current.totalRaw");
    if (totalRaw?.gt(0))
      engine.set(
        "holders.flows.largeTransfers",
        transfers
          .filter((e) => e.amountRaw && new D(e.amountRaw).div(totalRaw).gte("0.01"))
          .slice(0, 20)
          .map((e) => `${e.transactionHash}: ${e.amountRaw} raw; >=1% of anchored supply; not USD notional`),
        eventEvidence,
        options,
      );
    for (const [classification, id, direction] of [
      ["pool", "poolInflowRaw", "to"],
      ["pool", "poolOutflowRaw", "from"],
      ["bridge", "bridgeInflowRaw", "to"],
      ["custodian", "custodianInflowRaw", "to"],
      ["treasury", "treasuryOutflowRaw", "from"],
    ] as const) {
      const addresses = rows
        .filter((r) => r.kind === "holder")
        .filter((h) => h.classification === classification && h.confidence === "direct")
        .map((h) => h.address.toLowerCase());
      if (addresses.length)
        engine.set(
          `holders.flows.${id}`,
          sum(transfers.filter((e) => addresses.includes(e[direction]?.toLowerCase() ?? ""))).toFixed(),
          eventEvidence,
          options,
        );
    }
  }
  const trades = rows.filter((r) => r.kind === "trade"),
    firstPool = trades[0]?.poolId;
  if (firstPool) {
    const same = trades.filter((t) => t.poolId === firstPool),
      ev = sources(same.flatMap((t) => t.evidenceIds)),
      options = {
        partial: "incomplete_history" as const,
        flags: ["verified pool deltas; observed recent window; not wallet proceeds"],
        basis: `${firstPool};${same[0]!.quoteCurrency}_per_token`,
      };
    const quantity = same.reduce((s, t) => s.plus(t.tokenQuantity), new D(0)),
      quote = same.reduce((s, t) => s.plus(t.quoteQuantity), new D(0));
    if (quantity.gt(0)) engine.set("technicals.volume.vwap", quote.div(quantity).toFixed(), ev, options);
    const identified = trades.filter((t) => t.initiator !== null),
      byInitiator = new Map<string, InstanceType<typeof D>>();
    for (const trade of identified)
      byInitiator.set(trade.initiator!, (byInitiator.get(trade.initiator!) ?? new D(0)).plus(trade.tokenQuantity));
    if (identified.length) {
      const iev = sources(identified.flatMap((t) => t.evidenceIds)),
        flags = {
          partial: "incomplete_history" as const,
          flags: [
            "Heuristic v1; sampled transaction initiators may be routers, smart accounts or shared infrastructure; not beneficial ownership or manipulation proof",
          ],
        };
      engine.set("activity.swaps.takerCount", String(byInitiator.size), iev, {
        ...flags,
        basis: "distinct transaction initiators in observed swap sample",
      });
      const total = identified.reduce((n, t) => n.plus(t.tokenQuantity), new D(0));
      engine.set(
        "activity.integrity.concentratedTrading",
        [...byInitiator]
          .sort((a, b) => b[1].cmp(a[1]))
          .slice(0, 10)
          .map(
            ([address, amount]) =>
              `${address}: ${amount.div(total).mul(100).toFixed()}% of identified sample token turnover`,
          ),
        iev,
        flags,
      );
      const ordered = [...identified].sort((a, b) =>
          BigInt(a.blockNumber) < BigInt(b.blockNumber)
            ? -1
            : BigInt(a.blockNumber) > BigInt(b.blockNumber)
              ? 1
              : a.logIndex - b.logIndex,
        ),
        matched: string[] = [],
        roundTrips: string[] = [],
        sandwiches: string[] = [];
      for (let i = 0; i < ordered.length && i < 500; i++) {
        const a = ordered[i]!;
        const other = ordered
          .slice(i + 1)
          .find(
            (b) =>
              b.poolId === a.poolId &&
              b.side !== a.side &&
              b.tokenQuantity === a.tokenQuantity &&
              Math.abs(Date.parse(b.timestamp) - Date.parse(a.timestamp)) <= 300000,
          );
        if (other && matched.length < 20)
          matched.push(
            `${a.id} / ${other.id}: equal token quantity, opposite sides within five minutes; routing/rebalancing can explain`,
          );
        const reverse = ordered
          .slice(i + 1)
          .find((b) => b.poolId === a.poolId && b.transactionHash === a.transactionHash && b.side !== a.side);
        if (reverse && roundTrips.length < 20)
          roundTrips.push(
            `${a.id} / ${reverse.id}: same-transaction round trip; arbitrage/routing can explain; no flash-loan attribution`,
          );
        const b = ordered[i + 1],
          d = ordered[i + 2];
        if (
          b &&
          d &&
          a.poolId === b.poolId &&
          a.poolId === d.poolId &&
          a.blockHash === b.blockHash &&
          a.blockHash === d.blockHash &&
          a.initiator === d.initiator &&
          a.initiator !== b.initiator &&
          a.side === b.side &&
          a.side !== d.side &&
          sandwiches.length < 20
        )
          sandwiches.push(
            `${a.id} / ${b.id} / ${d.id}: same-block initiator A/B/A and directional reversal; candidate sandwich pattern, not demonstrated MEV`,
          );
      }
      engine.set("activity.integrity.matchedTrades", matched, iev, flags);
      engine.set("activity.integrity.flashRoundTrips", roundTrips, iev, flags);
      engine.set("activity.integrity.sandwichPatterns", sandwiches, iev, flags);
      const deployment = value("identity.contract.deploymentTime");
      if (typeof deployment === "string") {
        const early = identified.filter(
          (t) =>
            t.side === "buy" &&
            Date.parse(t.timestamp) >= Date.parse(deployment) &&
            Date.parse(t.timestamp) < Date.parse(deployment) + 86400000,
        );
        if (early.length)
          engine.set(
            "activity.integrity.earlyLaunchConcentration",
            [
              `${new Set(early.map((t) => t.initiator)).size} observed initiating addresses in ${early.length} first-day buys; incomplete launch sample`,
            ],
            iev,
            flags,
          );
      }
    }
    engine.set("activity.swaps.count", String(trades.length), ev, options);
    if (engine.target.decimals !== null)
      for (const side of ["buy", "sell"] as const)
        engine.set(
          `activity.swaps.${side}QuantityRaw`,
          trades
            .filter((t) => t.side === side)
            .reduce((s, t) => s.plus(t.tokenQuantity), new D(0))
            .mul(new D(10).pow(engine.target.decimals))
            .toFixed(0),
          sources(trades.flatMap((t) => t.evidenceIds)),
          options,
        );
    engine.set(
      "activity.transactions.protocols",
      [...new Set(pools.filter((p) => trades.some((t) => t.poolId === p.id)).map((p) => p.protocol))],
      ev,
      options,
    );
  }
  for (const fund of rows.filter((r) => r.kind === "fund").slice(-1)) {
    const ev = sources(fund.evidenceIds),
      options = { basis: `${fund.id};${fund.asOf};${fund.currency};issuer_fund_snapshot` };
    for (const key of ["objective", "index", "expenseRatioPct", "leverage", "inverse"] as const)
      if (fund[key] !== null) engine.set(`issuer.fund.${key}`, fund[key], ev, options);
    if (fund.currency === "USD")
      for (const key of ["nav", "aum"] as const)
        if (fund[key] !== null) engine.set(`issuer.fund.${key}`, fund[key], ev, options);
    engine.set("issuer.fund.navDate", fund.asOf, ev, options);
    if (fund.holdings.length && fund.holdings.every((h) => new D(h.weightPct).gte(0) && new D(h.weightPct).lte(100))) {
      const holdings = [...fund.holdings].sort((a, b) => new D(b.weightPct).cmp(a.weightPct));
      engine.set(
        "issuer.fund.holdings",
        holdings.slice(0, 20).map((h) => `${h.identifier}: ${h.name} ${h.weightPct}%`),
        ev,
        { ...options, ...(!fund.completeHoldings ? { partial: "pagination_incomplete" as const } : {}) },
      );
      if (
        fund.completeHoldings &&
        holdings
          .reduce((n, h) => n.plus(h.weightPct), new D(0))
          .minus(100)
          .abs()
          .lte("0.5")
      )
        engine.set(
          "issuer.fund.concentrationPct",
          holdings
            .slice(0, 10)
            .reduce((s, h) => s.plus(h.weightPct), new D(0))
            .toFixed(),
          ev,
          { ...options, flags: ["top ten reported fund holdings; not token holder concentration"] },
        );
      for (const [field, id] of [
        ["sector", "sectors"],
        ["geography", "geography"],
      ] as const) {
        const grouped = new Map<string, InstanceType<typeof D>>();
        for (const h of holdings)
          if (h[field]) grouped.set(h[field], (grouped.get(h[field]) ?? new D(0)).plus(h.weightPct));
        if (grouped.size)
          engine.set(
            `issuer.fund.${id}`,
            [...grouped].slice(0, 64).map(([k, v]) => `${k}: ${v.toFixed()}%`),
            ev,
            { ...options, partial: "pagination_incomplete" },
          );
      }
    }
    if (fund.distributions.length)
      engine.set(
        "issuer.fund.distributions",
        fund.distributions.slice(0, 64).map((d) => `${d.date}: ${d.amount} ${d.currency}`),
        ev,
        options,
      );
  }
  for (const series of rows
    .filter((r) => r.kind === "series")
    .filter((r) => r.basis === "token_usd")
    .slice(0, 1)) {
    const bars = series.candles.filter((c) => c.complete).sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
      last = bars.at(-1);
    if (!last) continue;
    for (const [id, days] of [
      ["d7", 7],
      ["d30", 30],
    ] as const) {
      const at = bars.find((b) => Date.parse(b.timestamp) === Date.parse(last.timestamp) - days * 86400000);
      if (at && new D(at.close).gt(0))
        engine.set(
          `market.returns.${id}`,
          new D(last.close).div(at.close).minus(1).mul(100).toFixed(),
          sources(series.evidenceIds),
          { basis: series.id, flags: ["exact completed interval endpoints"] },
        );
    }
  }
  void anchor;
}
