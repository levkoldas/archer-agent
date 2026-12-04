import { createHash } from "node:crypto";
import { parseAbi, type Abi, type Address } from "viem";
import {
  analysisEvidenceSchema,
  analysisMetricRegistry,
  type AnalysisEvidence,
  type AnalysisModule,
  type AnalysisReason,
  type AnalysisRow,
} from "@robinhood-agent/shared";
import {
  AnalysisMetricEngine,
  contentHash,
  type AnalysisCollectorContext,
  type AnalysisCollectorResult,
} from "@robinhood-agent/token-analysis";
import { getRobinhoodChainClients } from "../networks.js";
import { waitForPermit } from "../http/distributed-limiter.js";
import { AnalysisProviderError } from "./http.js";

export class Collector {
  readonly engine: AnalysisMetricEngine;
  readonly evidence: AnalysisEvidence[] = [];
  readonly rows: AnalysisRow[] = [];
  constructor(
    readonly moduleId: AnalysisModule,
    readonly context: AnalysisCollectorContext,
  ) {
    this.engine = new AnalysisMetricEngine(context.target, new Date().toISOString());
    context.checkpoint?.(() =>
      structuredClone({
        moduleId,
        metrics: [...this.engine.metrics.values()],
        evidence: this.evidence,
        rows: this.rows,
        target: context.target,
        anchor: context.anchor,
      }),
    );
  }
  add(evidence: AnalysisEvidence) {
    this.evidence.push(evidence);
    return evidence;
  }
  set(
    id: string,
    value: unknown,
    evidence: AnalysisEvidence | AnalysisEvidence[],
    options: Parameters<AnalysisMetricEngine["set"]>[3] = {},
  ) {
    this.engine.set(id, value, Array.isArray(evidence) ? evidence : [evidence], options);
  }
  missing(id: string, reason: AnalysisReason) {
    this.engine.missing(id, reason);
  }
  fail(error: unknown, prefix?: string) {
    const reason =
      error instanceof AnalysisProviderError
        ? error.reason
        : this.context.signal.aborted
          ? "budget_exhausted"
          : "provider_error";
    for (const s of analysisMetricRegistry.filter(
      (s) => s.moduleId === this.moduleId && (!prefix || s.id.startsWith(prefix)),
    ))
      if (!this.engine.metrics.has(s.id)) this.missing(s.id, reason);
  }
  result(reason: AnalysisReason = "not_indexed"): AnalysisCollectorResult {
    for (const spec of analysisMetricRegistry.filter((s) => s.moduleId === this.moduleId))
      if (!this.engine.metrics.has(spec.id)) this.missing(spec.id, reason);
    return {
      moduleId: this.moduleId,
      metrics: [...this.engine.metrics.values()],
      evidence: this.evidence,
      rows: this.rows,
    };
  }
  state(value: unknown, label = "pinned-state") {
    const normalized = JSON.stringify(value, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    const hash = createHash("sha256").update(normalized).digest("hex"),
      anchor = this.context.anchor;
    return this.add(
      analysisEvidenceSchema.parse({
        id: `ev-rpc-${label}-${hash.slice(0, 24)}`,
        provider: "robinhood-rpc",
        adapterVersion: "1",
        sourceUrl: `https://robinhoodchain.blockscout.com/address/${this.context.target.address}`,
        observedAt: new Date().toISOString(),
        sourceAsOf: anchor?.blockTimestamp ?? null,
        chainId: 4663,
        blockNumber: anchor?.blockNumber ?? null,
        blockHash: anchor?.blockHash ?? null,
        transactionHash: null,
        logIndex: null,
        scope: "public",
        payloadHash: hash,
        normalizedHash: hash,
        sourceKind: "onchain_state",
        coverage: {
          fromBlock: anchor?.blockNumber ?? null,
          toBlock: anchor?.blockNumber ?? null,
          from: anchor?.blockTimestamp ?? null,
          to: anchor?.blockTimestamp ?? null,
          complete: Boolean(anchor),
          observations: 1,
          policy: "ABI-backed read at L2 block; hash covers decoded RPC values, not original wire bytes",
        },
        licensePolicyId: "public-chain-v1",
        exportAllowed: true,
        originalEvidenceExpired: true,
        excerpt: null,
      }),
    );
  }
}
export async function readState(
  context: AnalysisCollectorContext,
  signature: string,
  args: readonly unknown[] = [],
  address: Address = context.target.address as Address,
): Promise<unknown> {
  context.signal.throwIfAborted();
  if (!context.anchor) throw new AnalysisProviderError("rpc_unavailable", "robinhood-rpc");
  const abi = parseAbi([signature]) as Abi;
  const fn = abi.find((v) => v.type === "function");
  if (!fn || fn.type !== "function") throw new Error("Expected a reviewed function ABI");
  await waitForPermit(
    "token-analysis-rpc",
    "anchored-read",
    { ratePerSecond: 8, burst: 4 },
    { timeoutMs: 2000, abortSignal: context.signal },
  );
  const result = await getRobinhoodChainClients().public.readContract({
    address,
    abi,
    functionName: fn.name,
    args,
    blockNumber: BigInt(context.anchor.blockNumber),
  });
  context.signal.throwIfAborted();
  return result;
}
export async function optionalState(
  context: AnalysisCollectorContext,
  signature: string,
  args: readonly unknown[] = [],
  address?: Address,
) {
  try {
    return await readState(context, signature, args, address);
  } catch {
    return undefined;
  }
}
export function prior(context: AnalysisCollectorContext, id: string): string | boolean | string[] | null {
  const metric = context.priorMetrics.findLast((m) => m.id === id && "value" in m);
  return metric && "value" in metric ? metric.value : null;
}
export function assertedEvidence(
  provider: string,
  value: unknown,
  sourceUrl: string | null,
  sourceAsOf: string | null = null,
  observedAt: string = new Date().toISOString(),
): AnalysisEvidence {
  const hash = contentHash(value);
  return analysisEvidenceSchema.parse({
    id: `ev-${provider}-${hash.slice(0, 32)}`,
    provider,
    adapterVersion: "1",
    sourceUrl,
    observedAt,
    sourceAsOf,
    chainId: 4663,
    blockNumber: null,
    blockHash: null,
    transactionHash: null,
    logIndex: null,
    scope: "public",
    payloadHash: hash,
    normalizedHash: hash,
    sourceKind: "issuer",
    coverage: {
      fromBlock: null,
      toBlock: null,
      from: sourceAsOf,
      to: sourceAsOf,
      complete: false,
      observations: 1,
      policy: "normalized upstream response; original wire body not retained",
    },
    licensePolicyId: "attribution-derived-v1",
    exportAllowed: true,
    originalEvidenceExpired: true,
    excerpt: null,
  });
}
