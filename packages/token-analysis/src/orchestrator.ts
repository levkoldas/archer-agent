import { ReadMemo, withReadMemo } from "@robinhood-agent/cache";
import {
  analysisModuleIds,
  analysisMetricRegistry,
  type AnalysisInput,
  type AnalysisSnapshot,
  type AnalysisModule,
} from "@robinhood-agent/shared";
import { AnalysisMetricEngine, assembleSnapshot, emptyTarget } from "./engine.js";
import type { AnalysisCollector, AnalysisCollectorContext, AnalysisCollectorResult } from "./ports.js";

export class AnalysisOrchestrator {
  constructor(
    private readonly collectors: AnalysisCollector[],
    private readonly clock: () => Date = () => new Date(),
  ) {}
  async run(
    input: AnalysisInput,
    options: {
      configFingerprint: string;
      createdAt: string;
      deadlineMs: number;
      startedAt: string;
      publish: (snapshot: AnalysisSnapshot) => Promise<boolean>;
      signal?: AbortSignal;
      sourceRegistry?: unknown;
    },
  ) {
    const memo = new ReadMemo();
    try { return await withReadMemo(memo, async () => {
    const deadline = options.deadlineMs > 0 ? AbortSignal.timeout(options.deadlineMs) : AbortSignal.abort();
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    const context: AnalysisCollectorContext = {
      input,
      readMemo: memo,
      cutoff: options.createdAt,
      target: emptyTarget(input.address),
      anchor: null,
      signal,
      priorMetrics: [],
      priorRows: [],
      sourceRegistry: options.sourceRegistry,
    };
    const evidence: AnalysisCollectorResult["evidence"] = [],
      settled: AnalysisModule[] = [];
    const collect = async (collector: AnalysisCollector): Promise<AnalysisCollectorResult> => {
      const engine = new AnalysisMetricEngine(context.target, this.clock().toISOString());
      const checkpoints: Array<() => AnalysisCollectorResult> = [];
      let onAbort: (() => void) | undefined;
      try {
        signal.throwIfAborted();
        // Every transport also observes the same signal; the race fences late data.
        return await new Promise<AnalysisCollectorResult>((resolve, reject) => {
          onAbort = () => reject(new Error("Analysis collection aborted", { cause: signal.reason }));
          signal.addEventListener("abort", onAbort, { once: true });
          collector
            .collect({
              ...context,
              checkpoint: (read) => {
                checkpoints.push(read);
              },
              target: { ...context.target, facets: [...context.target.facets] },
              priorMetrics: [...context.priorMetrics],
              priorRows: [...context.priorRows],
            })
            .then(resolve, reject);
        });
      } catch {
        const parts = checkpoints.map((read) => read());
        const partial = parts.length
          ? {
              ...parts[0]!,
              metrics: parts.flatMap((p) => p.metrics),
              evidence: parts.flatMap((p) => p.evidence),
              rows: parts.flatMap((p) => p.rows),
            }
          : undefined;
        for (const spec of analysisMetricRegistry.filter(
          (s) => s.moduleId === collector.moduleId && !partial?.metrics.some((m) => m.id === s.id),
        ))
          engine.missing(spec.id, signal.aborted ? "budget_exhausted" : "provider_error");
        return {
          moduleId: collector.moduleId,
          metrics: [...(partial?.metrics ?? []), ...engine.metrics.values()],
          evidence: partial?.evidence ?? [],
          rows: partial?.rows ?? [],
          ...(partial?.target ? { target: partial.target } : {}),
          ...(partial?.anchor !== undefined ? { anchor: partial.anchor } : {}),
        };
      } finally {
        if (onAbort) signal.removeEventListener("abort", onAbort);
      }
    };
    const accept = (result: AnalysisCollectorResult, stageTarget: AnalysisCollectorContext["target"]) => {
      if (result.target) {
        // Each parallel collector started from the same target. Apply only
        // its changes so a sibling's unchanged fields cannot undo progress.
        const changes = Object.fromEntries(
          Object.entries(result.target).filter(
            ([key, value]) => key !== "facets" && value !== stageTarget[key as keyof typeof stageTarget],
          ),
        );
        context.target = {
          ...context.target,
          ...changes,
          facets: [...new Set([...context.target.facets, ...result.target.facets])],
        };
      }
      if (result.moduleId === "identity" && result.anchor !== undefined) context.anchor = result.anchor;
      context.priorMetrics.push(...result.metrics);
      context.priorRows.push(...result.rows);
      evidence.push(...result.evidence);
      settled.push(result.moduleId);
    };
    const publish = (terminal: boolean) =>
      options.publish(
        assembleSnapshot({
          target: context.target,
          anchor: context.anchor,
          metrics: context.priorMetrics,
          evidence,
          rows: context.priorRows,
          historyDays: input.historyDays,
          configFingerprint: options.configFingerprint,
          createdAt: options.createdAt,
          startedAt: options.startedAt,
          now: this.clock().toISOString(),
          settled,
          terminal,
        }),
      );
    const identity = this.collectors.find((c) => c.moduleId === "identity");
    if (identity && !signal.aborted) accept(await collect(identity), context.target);
    if (!signal.aborted && !(await publish(false))) return false;
    // Dependencies are explicit and a maximum of four collectors run concurrently.
    const stages: AnalysisModule[][] = [
      ["contract", "security", "supply", "market"],
      ["holders", "liquidity", "stock_token", "context"],
      ["activity", "issuer", "defi"],
      ["technicals"],
    ];
    for (const stage of stages) {
      if (signal.aborted) break;
      const stageTarget = context.target;
      const results = await Promise.allSettled(
        stage
          .map((id) => this.collectors.find((c) => c.moduleId === id))
          .filter((c): c is AnalysisCollector => Boolean(c))
          .map(collect),
      );
      if (!results.length) continue;
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
        accept(result.value, stageTarget);
      }
      if (!signal.aborted && !(await publish(false))) return false;
    }
    for (const id of analysisModuleIds)
      if (!settled.includes(id)) {
        const engine = new AnalysisMetricEngine(context.target, this.clock().toISOString());
        for (const spec of analysisMetricRegistry.filter((s) => s.moduleId === id))
          engine.missing(spec.id, "budget_exhausted");
        context.priorMetrics.push(...engine.metrics.values());
      }
    return publish(true);
    }); } finally { memo.clear(); }
  }
}
