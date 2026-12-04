import { createHash } from "node:crypto";
import {
  analysisMetricRegistry,
  analysisMetricSchema,
  analysisMetricSpec,
  analysisModuleIds,
  analysisSnapshotSchema,
  metricApplicability,
  type AnalysisTarget,
  type AnalysisMetric,
  type AnalysisEvidence,
  type AnalysisRow,
  type AnalysisReason,
  type AnalysisModule,
  type AnalysisSnapshot,
  type AnalysisAnchor,
  type AnalysisFinding,
} from "@robinhood-agent/shared";
import { deriveAnalysisMetrics } from "./derived.js";
import { D, technicalStatistics, benchmarkStatistics } from "./math.js";

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const contentHash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function emptyTarget(address: string): AnalysisTarget {
  return {
    chainId: 4663,
    address,
    addressLower: address.toLowerCase(),
    contractType: "unknown",
    issuerStatus: "unknown",
    onchainIdentity: "unavailable",
    launchProvenance: "unknown",
    assetUid: null,
    securityId: null,
    name: null,
    symbol: null,
    decimals: null,
    facets: [],
  };
}
export const emptyCoverage = () => ({
  known: 0,
  applicable: 0,
  partial: 0,
  unavailable: 0,
  stale: 0,
  excluded: 0,
  unknownApplicability: 0,
});
export function metricCoverage(metrics: AnalysisMetric[]) {
  const counts = emptyCoverage();
  for (const metric of metrics) {
    if (metric.applicability === "unknown") counts.unknownApplicability++;
    else if (metric.applicability === "not_applicable") counts.excluded++;
    else counts.applicable++;
    if (metric.availability === "available") counts.known++;
    if (metric.availability === "partial") counts.partial++;
    if (metric.availability === "unavailable") counts.unavailable++;
    if (metric.freshness === "stale") counts.stale++;
  }
  return counts;
}
export class AnalysisMetricEngine {
  readonly metrics = new Map<string, AnalysisMetric>();
  constructor(
    readonly target: AnalysisTarget,
    readonly now: string,
  ) {}
  missing(id: string, reason: AnalysisReason, evidenceIds: string[] = []) {
    const spec = analysisMetricSpec(id);
    if (!spec) throw new Error(`Unregistered metric ${id}`);
    const applicability = metricApplicability(id, this.target);
    this.metrics.set(
      id,
      analysisMetricSchema.parse({
        id,
        moduleId: spec.moduleId,
        unit: spec.unit,
        basis: spec.basis,
        evidenceIds,
        formulaId: id,
        formulaVersion: "1",
        inputMetricIds: [],
        asOf: null,
        freshness: "unknown",
        qualityFlags: [],
        applicability,
        availability: applicability === "not_applicable" ? "not_applicable" : "unavailable",
        reasonCode:
          applicability === "not_applicable"
            ? this.target.contractType === "not_contract"
              ? "not_contract"
              : "not_applicable"
            : reason,
      }),
    );
  }
  set(
    id: string,
    value: unknown,
    evidence: AnalysisEvidence[],
    options: { partial?: AnalysisReason; flags?: string[]; basis?: string; inputs?: string[] } = {},
  ) {
    const spec = analysisMetricSpec(id);
    if (!spec) throw new Error(`Unregistered metric ${id}`);
    if (metricApplicability(id, this.target) === "not_applicable") {
      this.missing(id, "not_applicable");
      return;
    }
    const parsed = spec.valueSchema.safeParse(value);
    if (!parsed.success) {
      this.missing(
        id,
        "schema_drift",
        evidence.map((e) => e.id),
      );
      return;
    }
    if (!evidence.length) {
      this.missing(id, "not_indexed");
      return;
    }
    const timestamps = evidence
      .map((e) => e.sourceAsOf ?? (e.sourceKind === "onchain_state" ? e.coverage.to : null))
      .filter((s): s is string => Boolean(s))
      .sort();
    const asOf = timestamps[0] ?? null;
    const coverage = evidence[0]!.coverage;
    this.metrics.set(
      id,
      analysisMetricSchema.parse({
        id,
        moduleId: spec.moduleId,
        unit: spec.unit,
        basis: options.basis ?? spec.basis,
        evidenceIds: evidence.map((e) => e.id).slice(0, 64),
        formulaId: id,
        formulaVersion: "1",
        inputMetricIds: options.inputs ?? [],
        asOf,
        freshness: asOf
          ? Date.parse(this.now) - Date.parse(asOf) > spec.freshnessSeconds * 1000
            ? "stale"
            : "fresh"
          : "unknown",
        qualityFlags: options.flags ?? [],
        applicability: "applicable",
        availability: options.partial ? "partial" : "available",
        value: parsed.data,
        ...(options.partial ? { reasonCode: options.partial, coverage } : {}),
      }),
    );
  }
  finalize(reasons: Partial<Record<AnalysisModule, AnalysisReason>>) {
    for (const spec of analysisMetricRegistry)
      if (!this.metrics.has(spec.id)) this.missing(spec.id, reasons[spec.moduleId] ?? "not_indexed");
    return [...this.metrics.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
}

/** Fixed rules; provider content cannot add rules, names, severity or instructions. */
export class AnalysisFindingEngine {
  evaluate(target: AnalysisTarget, metrics: AnalysisMetric[], now: string): AnalysisFinding[] {
    const byId = new Map(metrics.map((m) => [m.id, m]));
    const findings: AnalysisFinding[] = [];
    const add = (
      id: string,
      ruleId: string,
      severity: AnalysisFinding["severity"],
      title: string,
      explanation: string,
      confidence: AnalysisFinding["confidence"] = "direct",
    ) => {
      const m = byId.get(id);
      if (!m || !("value" in m)) return;
      findings.push({
        id: `finding-${ruleId}`,
        ruleId,
        ruleVersion: "1",
        moduleId: m.moduleId,
        metricIds: [id],
        severity,
        confidence,
        title,
        explanation,
        consequence: explanation,
        conditions: m.qualityFlags,
        evidenceIds: m.evidenceIds,
        contradictedEvidenceIds: [],
        observedAt: m.asOf ?? now,
        address: target.address,
        codeHash:
          typeof byId.get("identity.contract.codeHash") === "object" &&
          byId.get("identity.contract.codeHash")?.availability === "available"
            ? String((byId.get("identity.contract.codeHash") as AnalysisMetric & { value: string }).value)
            : null,
        lifecycle: "observed",
      });
    };
    const value = (id: string) => {
      const m = byId.get(id);
      return m && "value" in m ? m.value : null;
    };
    if (target.onchainIdentity === "mismatch")
      add(
        "identity.authenticity.verification",
        "official_identity_mismatch",
        "critical",
        "Official identity does not match",
        "The anchored UID differs from the exact official deployment record.",
      );
    const flags: Array<[string, string, AnalysisFinding["severity"], string, string, AnalysisFinding["confidence"]]> = [
      [
        "contract.proxy.cycle",
        "authority_cycle",
        "high",
        "Authority chain contains a cycle",
        "The bounded dependency inspection could not resolve the authority chain.",
        "direct",
      ],
      [
        "contract.proxy.truncated",
        "authority_incomplete",
        "medium",
        "Authority chain is incomplete",
        "The graph reached its inspection limit; downstream control remains unresolved.",
        "direct",
      ],
      [
        "contract.changes.implementationChanged",
        "implementation_changed",
        "high",
        "Implementation changed",
        "Code-specific assessments from the earlier implementation are no longer current.",
        "direct",
      ],
      [
        "security.restrictions.paused",
        "transfer_paused",
        "high",
        "Transfers are paused",
        "The anchored paused getter reports an active pause.",
        "direct",
      ],
      [
        "security.permissions.mintable",
        "privileged_mint",
        "medium",
        "Mint capability reported",
        "Additional supply may be created under the observed authority conditions; the scope of those conditions needs review.",
        "provider_reported",
      ],
      [
        "security.permissions.balanceMutable",
        "balance_mutation",
        "high",
        "Privileged balance modification reported",
        "The security provider reports a mechanism that may modify balances.",
        "provider_reported",
      ],
      [
        "security.sellability.honeypot",
        "sell_restriction",
        "high",
        "Vendor reports a sell restriction",
        "This is a provider assessment under its simulation conditions, not proof about every caller, amount or venue.",
        "provider_reported",
      ],
      [
        "security.sellability.cannotSellAll",
        "sell_all_restriction",
        "high",
        "Vendor reports restricted full sales",
        "Review venue, caller, amount and observation scope before interpreting this provider result.",
        "provider_reported",
      ],
    ];
    for (const [id, rule, severity, title, explanation, confidence] of flags)
      if (value(id) === true) add(id, rule, severity, title, explanation, confidence);
    const numeric = (id: string) => {
      const v = value(id);
      return typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? new D(v) : null;
    };
    if (numeric("holders.concentration.top1Pct")?.gt(50))
      add(
        "holders.concentration.top1Pct",
        "concentration_top1",
        "medium",
        "One address holds more than 50%",
        "This product threshold describes address concentration. Pool, bridge and custody balances can change its interpretation; it does not establish insider ownership.",
        "heuristic",
      );
    else if (numeric("holders.concentration.top10Pct")?.gt(80))
      add(
        "holders.concentration.top10Pct",
        "concentration_top10",
        "medium",
        "Ten addresses hold more than 80%",
        "A versioned concentration threshold was exceeded; address classes and coverage remain relevant.",
        "heuristic",
      );
    if (numeric("market.prices.premiumPct")?.abs().gt(5))
      add(
        "market.prices.premiumPct",
        "reference_divergence",
        "medium",
        "Market and reference differ by more than 5%",
        "The compatible observations differ. This does not establish an executable arbitrage.",
        "heuristic",
      );
    const liquidity = numeric("liquidity.markets.observedLiquidityUsd");
    if (liquidity?.lt(10000))
      add(
        "liquidity.markets.observedLiquidityUsd",
        "limited_liquidity",
        "medium",
        "Observed liquidity is limited",
        "The indexed market liquidity is below the 10,000 USD product threshold; headline supply value may not be executable.",
        "heuristic",
      );
    for (const [id, rule] of [
      ["security.coverage.contradictions", "security_disagreement"],
      ["context.quality.disagreements", "source_disagreement"],
    ]) {
      const v = value(id!);
      if (Array.isArray(v) && v.length)
        add(
          id!,
          rule!,
          "medium",
          "Sources disagree",
          "Retain each source's timestamp and scope; the observations are not interchangeable.",
          "corroborated",
        );
    }
    if (numeric("defi.stablecoin.deviationPct")?.abs().gt(2))
      add(
        "defi.stablecoin.deviationPct",
        "peg_deviation",
        "high",
        "Observed price differs from the stated peg",
        "The observed USD price differs by more than the 2% product threshold; source freshness and redeemability remain separate.",
        "heuristic",
      );
    if (value("stock_token.trading.halted") === true)
      add(
        "stock_token.trading.halted",
        "underlying_halt",
        "medium",
        "Underlying trading halt reported",
        "Issuer reference observations may describe a halted session and should not be treated as executable quotes.",
        "provider_reported",
      );
    for (const id of ["security.fees.buyTaxPct", "security.fees.sellTaxPct"])
      if (numeric(id)?.gt(10))
        add(
          id,
          "high_" + id.split(".").at(-1),
          "high",
          "Reported token tax exceeds 10%",
          "This provider assessment depends on the caller, venue, amount and observation time.",
          "provider_reported",
        );
    const totalValue = numeric("market.valuation.totalSupplyValueUsd");
    if (totalValue && liquidity?.gt(0) && totalValue.div(liquidity).gt(1000))
      add(
        "market.valuation.totalSupplyValueUsd",
        "valuation_liquidity_gap",
        "medium",
        "Supply value greatly exceeds observed liquidity",
        "Total supply value is more than 1,000 times indexed liquidity; this product threshold does not measure executable proceeds.",
        "heuristic",
      );
    const changed = value("stock_token.corporateActions.unmatchedChanges");
    if (Array.isArray(changed) && changed.length)
      add(
        "stock_token.corporateActions.unmatchedChanges",
        "unmatched_multiplier_change",
        "medium",
        "Multiplier change lacks matched corporate-action evidence",
        "The sampled multiplier changed between saved anchors. Review action dates and supported event history before attributing a cause.",
        "corroborated",
      );
    const dilution = numeric("supply.emissions.dilutionPct");
    if (dilution?.gt(5))
      add(
        "supply.emissions.dilutionPct",
        "supply_dilution",
        "medium",
        "Observed issuance exceeds 5% of supply",
        "The product threshold refers to the disclosed event window and supply basis, not future authorized emissions.",
        "heuristic",
      );
    const order = ["critical", "high", "medium", "low", "informational"];
    return findings.sort(
      (a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.ruleId.localeCompare(b.ruleId),
    );
  }
}
export function assembleSnapshot(input: {
  target: AnalysisTarget;
  anchor: AnalysisAnchor | null;
  metrics: AnalysisMetric[];
  evidence: AnalysisEvidence[];
  rows: AnalysisRow[];
  historyDays: number;
  configFingerprint: string;
  createdAt: string;
  startedAt: string | null;
  now: string;
  settled: AnalysisModule[];
  terminal: boolean;
}): AnalysisSnapshot {
  const engine = new AnalysisMetricEngine(input.target, input.now);
  const disagreements: string[] = [],
    disagreementEvidence = new Set<string>();
  for (const m of input.metrics) {
    const previous = engine.metrics.get(m.id);
    if (
      previous &&
      "value" in previous &&
      "value" in m &&
      canonicalJson(previous.value) !== canonicalJson(m.value) &&
      previous.evidenceIds.join() !== m.evidenceIds.join()
    ) {
      disagreements.push(`${m.id}: observations differ; compare source basis, scope and time`);
      for (const id of [...previous.evidenceIds, ...m.evidenceIds]) disagreementEvidence.add(id);
    }
    if (!previous || !("value" in previous) || "value" in m) engine.metrics.set(m.id, m);
  }
  const rowKey = (r: AnalysisRow) =>
    r.kind === "holder"
      ? `holder-${r.address}`
      : r.kind === "pool" ||
          r.kind === "series" ||
          r.kind === "document" ||
          r.kind === "event" ||
          r.kind === "corporate_action" ||
          r.kind === "trade" ||
          r.kind === "fund"
        ? `${r.kind}-${r.id}`
        : r.kind === "relation"
          ? `${r.kind}-${r.from}-${r.to}-${r.relationship}`
          : r.kind === "depth"
            ? `${r.kind}-${r.poolId}-${r.side}-${r.notionalUsd}`
            : `launch-${r.transactionHash}`;
  input = {
    ...input,
    rows: structuredClone([...new Map(input.rows.map((r) => [rowKey(r), r])).values()]),
    evidence: [...new Map(input.evidence.map((e) => [e.id, e])).values()],
  };
  const series =
    input.rows.find((r) => r.kind === "series" && r.basis === "token_usd") ??
    input.rows.find((r) => r.kind === "series" && r.basis === "token_quote");
  if (series?.kind === "series") {
    const evidence = input.evidence.filter((e) => series.evidenceIds.includes(e.id));
    for (const [id, value] of technicalStatistics(series))
      engine.set(id, value, evidence, {
        basis: `${series.id};${series.semantics};${series.intervalSeconds}s;365_day_calendar`,
        flags: ["contiguous_complete_observations_only"],
      });
    engine.set("technicals.coverage.seriesId", series.id, evidence);
    engine.set("technicals.coverage.semantics", series.semantics, evidence);
    engine.set("technicals.coverage.observations", String(series.candles.length), evidence);
    engine.set("technicals.coverage.intervalSeconds", String(series.intervalSeconds), evidence);
    engine.set(
      "technicals.coverage.warmup",
      "SMA seed for EMA; Wilder RSI/ATR; excludes incomplete bars; gaps reset warm-up",
      evidence,
    );
  }
  if (disagreements.length)
    engine.set(
      "context.quality.disagreements",
      disagreements.slice(0, 64),
      input.evidence.filter((e) => disagreementEvidence.has(e.id)),
      {
        partial: "incompatible_price_basis",
        flags: ["different observations retained; disagreement does not identify the correct source"],
      },
    );
  if (series?.kind === "series")
    for (const benchmark of input.rows
      .filter((r) => r.kind === "series")
      .filter((r) => r.basis === "underlying_usd")
      .slice(0, 1)) {
      const stats = benchmarkStatistics(series, benchmark);
      if (stats)
        for (const [id, value] of Object.entries(stats))
          engine.set(
            `technicals.benchmark.${id}`,
            value,
            input.evidence.filter((e) => [...series.evidenceIds, ...benchmark.evidenceIds].includes(e.id)),
            {
              basis: `${series.id};benchmark=${benchmark.id};${series.adjustmentVersion}`,
              flags: [
                "minimum 30 aligned contiguous return pairs; sample covariance; matching currency and adjustment version",
              ],
            },
          );
    }
  deriveAnalysisMetrics(engine, input.rows, input.evidence, input.anchor);
  const metrics = engine.finalize({ technicals: "insufficient_observations" });
  const coverage = metricCoverage(metrics);
  const status = input.terminal
    ? coverage.known === 0
      ? "failed"
      : coverage.unavailable || coverage.partial || coverage.unknownApplicability
        ? "partial"
        : "completed"
    : "collecting";
  const cutoff = input.evidence
    .map((e) => e.sourceAsOf)
    .filter((s): s is string => s !== null)
    .sort();
  const snapshot = {
    schemaVersion: 1 as const,
    engineVersion: "1" as const,
    rulesVersion: "1" as const,
    configFingerprint: input.configFingerprint,
    target: input.target,
    historyDays: input.historyDays,
    status,
    anchor: input.anchor,
    createdAt: input.createdAt,
    startedAt: input.startedAt,
    completedAt: input.terminal ? input.now : null,
    modules: analysisModuleIds.map((moduleId) => {
      const subset = metrics.filter((m) => m.moduleId === moduleId);
      const c = metricCoverage(subset);
      return {
        moduleId,
        status:
          input.settled.includes(moduleId) || input.terminal
            ? c.unavailable || c.partial || c.unknownApplicability
              ? "partial"
              : "completed"
            : "collecting",
        reasonCode: subset.find((m) => m.availability === "unavailable")?.reasonCode ?? null,
        coverage: c,
      };
    }),
    metrics,
    findings: new AnalysisFindingEngine().evaluate(input.target, metrics, input.now),
    evidence: input.evidence,
    rows: input.rows,
    coverage,
    historyCoverage: input.rows.filter((r) => r.kind === "series").map((r) => r.coverage),
    sourceCutoff: { oldest: cutoff[0] ?? null, newest: cutoff[cutoff.length - 1] ?? null },
  };
  return analysisSnapshotSchema.parse({ ...snapshot, snapshotHash: contentHash(snapshot) });
}
