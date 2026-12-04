import { z } from "zod";
import {
  EquityResearchDbRepository,
  equitySecurityIdsForTokenAddresses,
  getDexChartFallback,
  pool,
} from "@robinhood-agent/db";
import { EquityResearchReadService, systemClock } from "@robinhood-agent/equity-research";
import { createLogger } from "@robinhood-agent/logging";
import {
  Collector,
  assertedEvidence,
  collectAnalysisTrades,
  CoinGeckoHistoryClient,
  getRobinhoodChainClients,
  loadAnalysisSourceRegistry,
} from "@robinhood-agent/robinhood-chain";
import { D, contentHash, decimalString, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { analysisSeriesSchema, analysisEventSchema, analysisSnapshotSchema } from "@robinhood-agent/shared";
import { CachedEquityMarketDataReader } from "../equity-research-market-data.js";

const log = createLogger({ service: "token-analysis" });

async function isCanonicalHistoryBlock(
  context: AnalysisCollectorContext,
  blockNumber: string,
  blockHash: string,
) {
  if (context.anchor?.blockNumber === blockNumber) return context.anchor.blockHash === blockHash;
  context.signal.throwIfAborted();
  try {
    const block = await getRobinhoodChainClients().public.getBlock({ blockNumber: BigInt(blockNumber) });
    return block.hash === blockHash;
  } catch (error) {
    context.signal.throwIfAborted();
    log.warn({ err: error, blockNumber }, "Could not verify historical token analysis evidence");
    return false;
  }
}

export async function collectAnalysisIssuer(context: AnalysisCollectorContext) {
  const c = new Collector("issuer", context);
  if (context.target.onchainIdentity !== "verified") return c.result("unresolved_identity");
  const links = await equitySecurityIdsForTokenAddresses(4663, [context.target.address]);
  const securityId = links.get(context.target.addressLower);
  if (!securityId) return c.result("unresolved_identity");
  const reads = new EquityResearchReadService(
    new EquityResearchDbRepository(),
    new CachedEquityMarketDataReader(),
    systemClock,
  );
  const overview = await reads.overview(securityId, null, false),
    security = overview.data.security;
  if (
    security.identityStatus !== "resolved" ||
    security.token.address.toLowerCase() !== context.target.addressLower ||
    security.token.chainId !== 4663 ||
    security.token.rhjAssetId !== context.target.assetUid
  )
    return c.result("unresolved_identity");
  context.target.securityId = securityId;
  if (["etf", "fund"].includes(security.securityType) && !context.target.facets.includes("fund"))
    context.target.facets.push("fund");
  const ev = c.add(
    assertedEvidence("equity-research", overview, "https://www.sec.gov/edgar/search/", overview.meta.freshestSourceAt),
  );
  c.set("issuer.identity.securityId", securityId, ev);
  c.set("issuer.identity.name", security.displayName, ev);
  c.set("issuer.identity.type", security.securityType, ev);
  c.set("issuer.identity.confidence", security.identityStatus, ev);
  const mapping: Record<string, string> = {
    revenue: "issuer.financials.revenue",
    net_income: "issuer.financials.netIncome",
    operating_margin: "issuer.financials.operatingMargin",
    free_cash_flow: "issuer.financials.freeCashFlow",
    total_debt: "issuer.financials.debt",
    roic: "issuer.financials.returnOnCapital",
    revenue_growth_yoy: "issuer.financials.growth",
    pe_ttm: "issuer.valuation.pe",
    enterprise_value: "issuer.valuation.enterpriseValue",
  };
  for (const metric of overview.data.metrics) {
    const id = mapping[metric.key];
    if (!id || metric.value === null) continue;
    if (context.target.facets.includes("fund") && (id.startsWith("issuer.financials") || id === "issuer.valuation.pe"))
      continue;
    if (metric.currency && metric.currency !== "USD") {
      c.missing(id, "incompatible_price_basis");
      continue;
    }
    c.set(id, metric.value, ev, {
      basis: `${securityId};${metric.periodicity};${metric.periodEnd};${metric.currency ?? metric.unit};${metric.formula ?? metric.key}`,
      flags: metric.qualityFlags.slice(0, 20),
    });
  }
  c.set("issuer.filings.count", String(overview.data.latestFilings.length), ev, { partial: "pagination_incomplete" });
  if (security.latestFilingAt) c.set("issuer.filings.latest", security.latestFilingAt, ev);
  const peers = await reads.peers(securityId, 8);
  c.set(
    "issuer.valuation.peers",
    peers.data.map((p) => JSON.stringify(p).slice(0, 1024)),
    ev,
  );
  for (const source of overview.meta.sources.slice(0, 30)) {
    const row = z
      .object({ url: z.string().url().optional(), title: z.string().optional() })
      .passthrough()
      .parse(source);
    if (!row.url) continue;
    const url = new URL(row.url);
    if (url.protocol !== "https:" || url.username || url.password) continue;
    url.search = "";
    url.hash = "";
    c.rows.push({
      kind: "document",
      id: contentHash(source),
      documentType: "filing",
      title: (row.title ?? "SEC filing source").slice(0, 240),
      url: url.toString(),
      publisher: "SEC / indexed equity research",
      publishedAt: null,
      retrievedAt: ev.observedAt,
      contentHash: contentHash(source),
      verifiedBinding: true,
      excerpt: null,
      evidenceIds: [ev.id],
    });
  }
  return { ...c.result("unverified_document"), target: context.target };
}

export async function collectAnalysisHistory(context: AnalysisCollectorContext) {
  const c = new Collector("technicals", context),
    now = new Date(),
    from = new Date(now.getTime() - Math.max(220, context.input.historyDays) * 86400000);
  const pools = context.priorRows
    .filter((r) => r.kind === "pool")
    .filter((r) => r.targetIsBase)
    .slice(0, 3);
  for (const selected of pools) {
    const bars = await getDexChartFallback(4663, context.target.addressLower, selected.address, "1d", from, now, 600);
    if (!bars.length) continue;
    const ev = c.add(
      assertedEvidence(
        "indexed-dex-samples",
        bars,
        `https://dexscreener.com/robinhood/${selected.address}`,
        bars.at(-1)!.lastObservedAt.toISOString(),
      ),
    );
    ev.sourceKind = "market_provider";
    c.rows.push(
      analysisSeriesSchema.parse({
        kind: "series",
        id: `sampled-dex-${selected.address}-USD-86400-v1`,
        poolId: selected.id,
        provider: "dexscreener-local-samples",
        currency: "USD",
        basis: "token_usd",
        semantics: "sampled_dexscreener_execution_price",
        intervalSeconds: 86400,
        adjustmentVersion: "unadjusted-v1",
        coverage: {
          fromBlock: null,
          toBlock: null,
          from: bars[0]!.bucketStart.toISOString(),
          to: bars.at(-1)!.lastObservedAt.toISOString(),
          complete: false,
          observations: bars.length,
          policy: "sampled closes; daily UTC; no actual trade OHLC or volume",
        },
        candles: bars.map((b) => ({
          timestamp: b.bucketStart.toISOString(),
          open: b.open,
          high: null,
          low: null,
          close: b.close,
          volume: null,
          complete: b.bucketStart.getTime() + 86400000 <= now.getTime(),
        })),
        evidenceIds: [ev.id],
      }),
    );
  }
  const registry = await loadAnalysisSourceRegistry(context.sourceRegistry);
  if (registry.coingeckoNetwork && pools[0]) {
    try {
      const client = new CoinGeckoHistoryClient(),
        candles = new Map<string, z.infer<typeof analysisSeriesSchema>["candles"][number]>(),
        evidenceIds: string[] = [];
      let before = Math.floor(now.getTime() / 1000);
      for (let page = 0; page < 3; page++) {
        const result = await client.history(
            registry.coingeckoNetwork.id,
            pools[0].address,
            context.target.address,
            before,
            context.signal,
          ),
          ev = c.add(result.evidence);
        evidenceIds.push(ev.id);
        const bars = result.value.data.attributes.ohlcv_list;
        for (const [timestamp, open, high, low, close, volume] of bars) {
          const iso = new Date(timestamp * 1000).toISOString();
          if (high < Math.max(open, close) || low > Math.min(open, close)) continue;
          candles.set(iso, {
            timestamp: iso,
            open: decimalString(open),
            high: decimalString(high),
            low: decimalString(low),
            close: decimalString(close),
            volume: decimalString(volume),
            complete: (timestamp + 86400) * 1000 <= now.getTime(),
          });
        }
        const oldest = bars.reduce((n, b) => Math.min(n, b[0]), before);
        if (!bars.length || oldest * 1000 <= from.getTime() || oldest >= before) break;
        before = oldest - 1;
      }
      const sorted = [...candles.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      c.rows.unshift(
        analysisSeriesSchema.parse({
          kind: "series",
          id: `coingecko-${pools[0].address}-USD-86400-v1`,
          poolId: pools[0].id,
          provider: "coingecko",
          currency: "USD",
          basis: "token_usd",
          semantics: "trades_ohlcv",
          intervalSeconds: 86400,
          adjustmentVersion: "unadjusted-v1",
          coverage: {
            fromBlock: null,
            toBlock: null,
            from: sorted[0]?.timestamp ?? null,
            to: sorted.at(-1)?.timestamp ?? null,
            complete: false,
            observations: sorted.length,
            policy:
              "provider OHLCV; skipped empty intervals; binary64 provider numeric precision; bounded plan history",
          },
          candles: sorted,
          evidenceIds,
        }),
      );
    } catch (error) {
      c.fail(error);
    }
  }
  const previousRow = context.anchor
    ? (await pool.query<{ body: unknown }>(
        `SELECT p.body FROM token_analysis_runs r
         JOIN token_analysis_report_revisions p ON p.run_id=r.id AND p.revision=r.latest_revision
         WHERE r.chain_id=4663 AND r.address=$1 AND r.data_validity='valid' AND r.status IN ('completed','partial')
           AND r.anchor_block<$2 ORDER BY r.anchor_block DESC,r.created_at DESC,r.id DESC LIMIT 1`,
        [context.target.addressLower, context.anchor.blockNumber],
      )).rows[0]
    : undefined;
  const previous = previousRow && analysisSnapshotSchema.parse(previousRow.body);
  if (previous?.anchor && await isCanonicalHistoryBlock(context, previous.anchor.blockNumber, previous.anchor.blockHash)) {
    const priorEv = c.add(
      assertedEvidence(
        "saved-canonical-report",
        { snapshotHash: previous.snapshotHash, anchor: previous.anchor },
        null,
        previous.anchor?.blockTimestamp ?? null,
      ),
    );
    const pairs: Array<[string, string]> = [
      ["identity.contract.codeHash", "contract.changes.codeChanged"],
      ["contract.proxy.implementations", "contract.changes.implementationChanged"],
      ["contract.authorities.owner", "contract.changes.authorityChanged"],
    ];
    for (const [input, id] of pairs) {
      const a = previous.metrics.find((m) => m.id === input && "value" in m),
        b = context.priorMetrics.findLast((m) => m.id === input && "value" in m);
      if (a && b && "value" in a && "value" in b)
        c.set(
          id,
          JSON.stringify(a.value) !== JSON.stringify(b.value),
          [priorEv, c.state({ metric: b, anchor: context.anchor }, "current-comparison")],
          { flags: [`compared with saved anchor ${previous.anchor?.blockNumber}; snapshot=${previous.snapshotHash}`] },
        );
    }
    const a = previous.metrics.find((m) => m.id === "stock_token.multiplier.currentRaw" && "value" in m),
      b = context.priorMetrics.findLast((m) => m.id === "stock_token.multiplier.currentRaw" && "value" in m);
    if (a && b && "value" in a && "value" in b && typeof a.value === "string" && typeof b.value === "string") {
      c.set(
        "stock_token.multiplier.history",
        [`${previous.anchor?.blockTimestamp}: ${a.value} raw`, `${context.anchor?.blockTimestamp}: ${b.value} raw`],
        priorEv,
        {
          partial: "incomplete_history",
          flags: ["sampled anchored observations; not exhaustive multiplier event history"],
        },
      );
      if (a.value !== b.value)
        c.set(
          "stock_token.corporateActions.unmatchedChanges",
          [`Multiplier changed from ${a.value} to ${b.value}; temporal association alone does not match an action`],
          priorEv,
          { partial: "incomplete_history" },
        );
    }
    for (const [input, id] of [
      ["defi.vault.assetsPerShare", "defi.vault.rateHistory"],
      ["holders.concentration.top10Pct", "holders.cohorts.concentrationChangePct"],
    ] as const) {
      const before = previous.metrics.find((m) => m.id === input && "value" in m),
        after = context.priorMetrics.findLast((m) => m.id === input && "value" in m);
      if (
        before &&
        after &&
        "value" in before &&
        "value" in after &&
        typeof before.value === "string" &&
        typeof after.value === "string" &&
        before.basis === after.basis
      ) {
        const ev = [priorEv, c.state({ current: after }, "current-history-point")];
        if (id === "defi.vault.rateHistory")
          c.set(
            id,
            [
              `${previous.anchor?.blockTimestamp}: ${before.value}`,
              `${context.anchor?.blockTimestamp}: ${after.value}`,
            ],
            ev,
            {
              partial: "incomplete_history",
              flags: ["Two saved anchored normalized asset/share observations; not an annualized yield"],
            },
          );
        else if (before.availability === "available" && after.availability === "available")
          c.set(id, new D(after.value).minus(before.value).toFixed(), ev, {
            basis: "percentage-point change in complete top-ten address concentration",
          });
      }
    }
    const oldHolders = previous.rows.filter((r) => r.kind === "holder"),
      currentHolders = context.priorRows.filter((r) => r.kind === "holder");
    if (oldHolders.length && currentHolders.length) {
      const old = new Set(oldHolders.map((h) => h.address.toLowerCase())),
        current = new Set(currentHolders.map((h) => h.address.toLowerCase()));
      for (const [id, count] of [
        ["newCount", [...current].filter((a) => !old.has(a)).length],
        ["lostCount", [...old].filter((a) => !current.has(a)).length],
      ] as const)
        c.set(`holders.population.${id}`, String(count), priorEv, {
          partial: "pagination_incomplete",
          flags: ["difference between observed holder samples; not a complete address population"],
        });
      c.set("holders.cohorts.retainedCount", String([...current].filter((a) => old.has(a)).length), priorEv, {
        partial: "pagination_incomplete",
      });
    }
  }
  const trades = await collectAnalysisTrades(context);
  c.rows.push(...trades.rows);
  for (const evidence of trades.evidence) c.add(evidence);
  // A complete cursor chunk can supplement recent acquisition; never serve cache rows outside its checked range.
  if (context.anchor) {
    const indexed = await pool.query<{ body: unknown; tip_block: string; tip_hash: string }>(
      `SELECT e.body, c.coverage->>'toBlock' AS tip_block,c.coverage->>'toHash' AS tip_hash
       FROM token_analysis_events e JOIN token_analysis_index_cursors c ON c.stream_id=$4
       WHERE e.chain_id=4663 AND e.address=$1 AND e.canonical AND e.timestamp>=$2
         AND e.block_number BETWEEN c.from_block AND least($3::numeric,(c.coverage->>'toBlock')::numeric)
       ORDER BY e.timestamp DESC,e.block_number DESC,e.log_index DESC LIMIT 1000`,
      [
        context.target.addressLower,
        new Date(Date.parse(context.anchor.blockTimestamp) - context.input.historyDays * 86_400_000),
        context.anchor.blockNumber,
        contentHash([4663, context.target.addressLower, "standard_events_v1"]),
      ],
    );
    const tip = indexed.rows[0];
    if (!tip || !(await isCanonicalHistoryBlock(context, tip.tip_block, tip.tip_hash)))
      return c.result("insufficient_observations");
    const existing = new Set(context.priorRows.filter((r) => r.kind === "event").map((r) => r.id));
    const events = indexed.rows.map((row) => analysisEventSchema.parse(row.body)).filter((event) => !existing.has(event.id));
    const newest = events[0], oldest = events.at(-1);
    if (newest && oldest) {
      const ev = c.add({
        ...assertedEvidence("canonical-event-index", events, null, newest.timestamp),
        sourceKind: "onchain_event",
        coverage: {
          fromBlock: oldest.blockNumber,
          toBlock: newest.blockNumber,
          from: oldest.timestamp,
          to: newest.timestamp,
          complete: false,
          observations: events.length,
          policy: "Bounded sample of standard events from checked index chunks; each row retains its block and transaction hashes",
        },
      });
      for (const event of events) {
        event.evidenceIds = [ev.id];
        c.rows.push(event);
      }
    }
  }
  return c.result("insufficient_observations");
}
