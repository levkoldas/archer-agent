import { getEnv } from "@robinhood-agent/config";
import { TokenAnalysisDbRepository } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { analysisMetricRegistry, analysisModuleIds } from "@robinhood-agent/shared";
import {
  AnalysisCursorCodec,
  AnalysisExportService,
  AnalysisOrchestrator,
  AnalysisReadService,
  AnalysisRequestService,
  contentHash,
  AnalysisMetricEngine,
  assembleSnapshot,
  emptyTarget,
  type AnalysisCollector,
} from "@robinhood-agent/token-analysis";
import {
  collectIdentity,
  collectContract,
  collectSecurity,
  collectSupply,
  collectHolders,
  collectActivity,
  collectMarkets,
  collectLiquidity,
  collectStockToken,
  collectDefi,
  collectContext,
  loadAnalysisSourceRegistry,
  tokenAnalysisCapabilities,
} from "@robinhood-agent/robinhood-chain";
import { getQueue, jobNames, queueNames, tokenAnalysisJobId } from "@robinhood-agent/queue";
import { collectAnalysisHistory, collectAnalysisIssuer } from "./token-analysis/enrichment.js";
const log = createLogger({ service: "token-analysis" });
export const tokenAnalysisRepository = new TokenAnalysisDbRepository();
export function tokenAnalysisCursorCodec() {
  const env = getEnv();
  return new AnalysisCursorCodec(env.BETTER_AUTH_SECRET_CURRENT, env.BETTER_AUTH_SECRET_PREVIOUS);
}
export async function tokenAnalysisFingerprint(
  sourceRegistry?: Awaited<ReturnType<typeof loadAnalysisSourceRegistry>>,
) {
  const env = getEnv(),
    registry = sourceRegistry ?? (await loadAnalysisSourceRegistry());
  return contentHash({
    engine: "1",
    registry,
    rpc: contentHash(env.ROBINHOOD_CHAIN_RPC_URL ?? ""),
    publicFallback: true,
    archive: contentHash(env.ROBINHOOD_CHAIN_ARCHIVE_RPC_URL ?? ""),
    ethereumRpc: contentHash(env.ETHEREUM_RPC_URL ?? ""),
    lighter: contentHash([env.LIGHTER_API_URL, env.LIGHTER_NETWORK]),
    blockscoutUrl: contentHash([env.BLOCKSCOUT_API_URL, env.BLOCKSCOUT_PRO_API_URL]),
    blockscout: contentHash(env.BLOCKSCOUT_API_KEY ?? ""),
    goplus: contentHash(env.GOPLUS_API_TOKEN ?? ""),
    coingecko: contentHash(env.COINGECKO_PRO_API_KEY ?? ""),
    github: Boolean(env.GITHUB_PUBLIC_READ_TOKEN),
    chainlink: "excluded",
  });
}
export async function enqueueTokenAnalysisRun(runId: string, version = 0) {
  await getQueue(queueNames.tokenAnalysis).add(
    jobNames.tokenAnalysisCollect,
    { runId, expectedVersion: version },
    {
      // Coalesce live deliveries, but let a still-queued run recover even if a
      // previous delivery completed before a new subscriber attached.
      deduplication: { id: tokenAnalysisJobId("collect", runId, version) },
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      removeOnFail: true,
    },
  );
}
export function tokenAnalysisServices() {
  const repository = tokenAnalysisRepository;
  return {
    repository,
    requests: new AnalysisRequestService(repository, tokenAnalysisFingerprint, async (workspaceId, analysisId) => {
      try {
        await enqueueTokenAnalysisRun(await repository.runForRequest(workspaceId, analysisId));
      } catch (error) {
        // The committed outbox event and queued-run sweep are authoritative.
        log.warn({ err: error, analysisId }, "Could not dispatch accepted token analysis immediately");
      }
    }),
    reads: new AnalysisReadService(
      repository,
      tokenAnalysisCursorCodec(),
      getEnv().TOKEN_ANALYSIS_EVIDENCE_RETENTION_DAYS,
    ),
    exports: new AnalysisExportService(repository, getEnv().TOKEN_ANALYSIS_EVIDENCE_RETENTION_DAYS),
  };
}
export async function processTokenAnalysisRun(runId: string, expectedVersion: number) {
  const claim = await tokenAnalysisRepository.claim(runId, expectedVersion);
  if (!claim) return { skipped: "unclaimed_or_terminal" };
  const claimReceivedAt = performance.now();
  const sourceRegistry = await loadAnalysisSourceRegistry();
  if (claim.configFingerprint !== (await tokenAnalysisFingerprint(sourceRegistry))) {
    const now = new Date().toISOString(),
      target = emptyTarget(claim.input.address);
    const engine = new AnalysisMetricEngine(target, now);
    for (const metric of analysisMetricRegistry) engine.missing(metric.id, "excluded_by_configuration");
    const published = await tokenAnalysisRepository.publish(
      runId,
      claim.version,
      assembleSnapshot({
        target,
        anchor: null,
        metrics: [...engine.metrics.values()],
        evidence: [],
        rows: [],
        historyDays: claim.input.historyDays,
        configFingerprint: claim.configFingerprint,
        createdAt: claim.createdAt,
        startedAt: claim.startedAt,
        now,
        settled: [...analysisModuleIds],
        terminal: true,
      }),
    );
    if (!published) return { skipped: "claim_closed" };
    return { skipped: "configuration_changed_refresh_required" };
  }
  const collectors: AnalysisCollector[] = [
    { moduleId: "identity", collect: collectIdentity },
    { moduleId: "contract", collect: collectContract },
    { moduleId: "security", collect: collectSecurity },
    { moduleId: "supply", collect: collectSupply },
    { moduleId: "holders", collect: collectHolders },
    { moduleId: "activity", collect: collectActivity },
    { moduleId: "market", collect: collectMarkets },
    { moduleId: "liquidity", collect: collectLiquidity },
    { moduleId: "stock_token", collect: collectStockToken },
    { moduleId: "defi", collect: collectDefi },
    { moduleId: "context", collect: collectContext },
    { moduleId: "issuer", collect: collectAnalysisIssuer },
    { moduleId: "technicals", collect: collectAnalysisHistory },
  ];
  const published = await new AnalysisOrchestrator(collectors).run(claim.input, {
    configFingerprint: claim.configFingerprint,
    createdAt: claim.createdAt,
    startedAt: claim.startedAt,
    deadlineMs: Math.max(0, Math.floor(claim.remainingMs - (performance.now() - claimReceivedAt))),
    sourceRegistry,
    publish: (snapshot) => tokenAnalysisRepository.publish(runId, claim.version, snapshot),
  });
  // Historical acquisition is enqueued by the terminal publication transaction.
  return published ? { completed: true } : { skipped: "claim_closed" };
}
export { tokenAnalysisCapabilities };
