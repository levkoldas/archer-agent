import { createHash } from "node:crypto";
import { z } from "zod";
import { getQueue, jobNames, queueNames } from "./queues.js";

export const tokenAnalysisJobSchema = z.object({ runId: z.string().uuid(), expectedVersion: z.number().int().nonnegative() }).strict();
export function tokenAnalysisJobId(kind: string, runId: string, version: number): string { return `token-analysis-${kind}-${createHash("sha256").update(`${runId}-${version}`).digest("hex").slice(0, 40)}`; }

/**
 * Job payload contracts. Payloads carry IDs only — processors load
 * authoritative state from PostgreSQL (§15.6).
 */

export const evaluateAutomationJobSchema = z.object({
  automationId: z.string().uuid(),
});
export type EvaluateAutomationJob = z.infer<typeof evaluateAutomationJobSchema>;

export const reconcileOrderJobSchema = z.object({
  userId: z.string().uuid(),
  tradeIntentId: z.string().uuid(),
  attemptId: z.string().uuid(),
});
export type ReconcileOrderJob = z.infer<typeof reconcileOrderJobSchema>;

/** The message body lives in `email_messages`, never in the queue. */
export const deliverEmailJobSchema = z.strictObject({
  messageId: z.string().uuid(),
});
export type DeliverEmailJob = z.infer<typeof deliverEmailJobSchema>;

export const summarizeConversationJobSchema = z.object({
  userId: z.string().uuid(),
  conversationId: z.string().uuid(),
});
export type SummarizeConversationJob = z.infer<typeof summarizeConversationJobSchema>;

export const revalidateMcpConnectionJobSchema = z.object({
  kind: z.literal("mcp-revalidate"),
  driver: z.enum(["generic", "robinhood"]),
  connectionId: z.string().uuid(),
  userId: z.string().uuid(),
});
export function revalidateMcpConnectionJobId(
  driver: "generic" | "robinhood",
  connectionId: string,
  bucket: number,
): string {
  return `mcp-revalidate-${driver}-${connectionId}-${bucket}`;
}

export const reconcileChainActionJobSchema = z.object({
  userId: z.string().uuid(),
  intentId: z.string().uuid(),
  attemptId: z.string().uuid(),
});
export type ReconcileChainActionJob = z.infer<typeof reconcileChainActionJobSchema>;

export const reconcileChainBridgeJobSchema = z.object({
  bridgeIntentId: z.string().uuid(),
});
export type ReconcileChainBridgeJob = z.infer<typeof reconcileChainBridgeJobSchema>;

export const chainRegistryRefreshJobSchema = z.strictObject({
  kind: z.literal("contracts"),
});
export type ChainRegistryRefreshJob = z.infer<typeof chainRegistryRefreshJobSchema>;

export const chainUpgradeMonitorJobSchema = z.object({
  sourceUrl: z.string().url().optional(),
});
export type ChainUpgradeMonitorJob = z.infer<typeof chainUpgradeMonitorJobSchema>;

export const sampleStockTokenRhjPricesJobSchema = z.object({
  chainId: z.literal(4663),
});
export type SampleStockTokenRhjPricesJob = z.infer<typeof sampleStockTokenRhjPricesJobSchema>;

// ---------------------------------------------------------------------------
// §19 DEX Screener market jobs (zero-Chainlink pipeline).
// ---------------------------------------------------------------------------

export const refreshStockTokenDexPairsJobSchema = z.object({
  chainId: z.literal(4663),
});
export type RefreshStockTokenDexPairsJob = z.infer<typeof refreshStockTokenDexPairsJobSchema>;

export const sampleStockTokenDexMarketJobSchema = z.object({
  chainId: z.literal(4663),
});
export type SampleStockTokenDexMarketJob = z.infer<typeof sampleStockTokenDexMarketJobSchema>;

export const pruneStockTokenDexCandlesJobSchema = z.object({
  chainId: z.literal(4663),
});
export type PruneStockTokenDexCandlesJob = z.infer<typeof pruneStockTokenDexCandlesJobSchema>;

// ---------------------------------------------------------------------------
// Equity Research ingestion. Payloads remain identifiers/cursors only; every
// processor reloads authoritative state and uses database upserts as the final
// idempotency boundary.
// ---------------------------------------------------------------------------
export const equityResearchAssetSyncJobSchema = z.object({ sourceVersion: z.string().max(200).optional() });
export const equityResearchIdentityResolveJobSchema = z.union([
  z.object({ linkId: z.string().uuid(), freshMapping: z.boolean().optional() }),
  z.object({ linkIds: z.array(z.string().uuid()).min(1).max(100), freshMapping: z.boolean().optional() }),
]);
export const equityResearchSecTickerSyncJobSchema = z.object({});
export const equityResearchSecSubmissionsSyncJobSchema = z.object({ issuerId: z.string().uuid() });
export const equityResearchSecCompanyFactsSyncJobSchema = z.object({ issuerId: z.string().uuid() });
export const equityResearchFilingFetchJobSchema = z.object({ filingId: z.string().uuid() });
export const equityResearchFilingExtractJobSchema = z.object({ documentId: z.string().uuid() });
export const equityResearchNormalizeJobSchema = z.object({
  issuerId: z.string().uuid(),
  sourcePayloadHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export const equityResearchMetricsRebuildJobSchema = z.object({ securityId: z.string().uuid() });
export const equityResearchDocumentIndexJobSchema = z.object({ documentId: z.string().uuid() });
export const equityResearchBriefGenerateJobSchema = z.object({
  briefId: z.string().uuid(),
  generationId: z.string().uuid(),
});
export const equityResearchFxSyncJobSchema = z.object({});
export const equityResearchReconcileJobSchema = z.object({});
export const equityResearchMaintenanceJobSchema = z.object({});

// ---------------------------------------------------------------------------
// A2A protocol jobs (§20.2). Payloads carry IDs and expected revisions only —
// processors load authoritative state from PostgreSQL.
// ---------------------------------------------------------------------------

const revisionStringSchema = z.string().regex(/^\d+$/, "must be a non-negative integer string");
export const uuidSchema = z.string().uuid();

export const executeA2aTaskJobSchema = z.object({
  taskId: uuidSchema,
  expectedStateRevision: revisionStringSchema,
});
export type ExecuteA2aTaskJob = z.infer<typeof executeA2aTaskJobSchema>;

export const syncA2aRemoteTaskJobSchema = z.object({
  taskId: uuidSchema,
  expectedStateRevision: revisionStringSchema,
});
export const deliverA2aPushJobSchema = z.object({
  deliveryId: uuidSchema,
  expectedAttempt: z.number().int().positive(),
});
export const maintainA2aConnectionJobSchema = z.object({
  connectionId: uuidSchema,
  expectedConfigurationRevision: revisionStringSchema,
});

export function executeA2aTaskJobId(taskId: string, stateRevision: string): string {
  return `a2a-task:${taskId}:${stateRevision}`;
}
export function syncA2aRemoteTaskJobId(taskId: string, stateRevision: string): string {
  return `a2a-sync:${taskId}:${stateRevision}`;
}
export function deliverA2aPushJobId(deliveryId: string, attempt: number): string {
  return `a2a-push:${deliveryId}:${attempt}`;
}

/** Deterministic stable job id builders (§12.5). */
export function reconcileOrderJobId(attemptId: string): string {
  return `reconcile-${attemptId}`;
}
export function chainActionReconciliationJobId(attemptId: string): string {
  return `chain-reconcile-${attemptId}`;
}
export function chainBridgeReconciliationJobId(bridgeIntentId: string): string {
  return `bridge-reconcile-${bridgeIntentId}`;
}
/** Tie a summary job to both the current cursor and the live branch tip. */
export function summarizeConversationJobId(conversationId: string, cursor: string, newestSequence: string): string {
  return `summary-${conversationId}-${cursor}-${newestSequence}`;
}
export function automationEvaluationJobId(automationId: string, scheduledFor: string): string {
  // BullMQ 5.81 rejects colons in custom job IDs. The ISO timestamp remains
  // deterministic after replacing its separators.
  return `evaluate-${automationId}-${scheduledFor.replaceAll(":", "-")}`;
}

function jobIdPart(value: string): string {
  return value.replaceAll(":", "-").replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 180);
}

export const equityResearchJobIds = {
  assetSync: (sourceVersion = "latest") => `equity-research-asset-${jobIdPart(sourceVersion)}`,
  identityResolve: (linkId: string, resolverVersion: string) => `equity-research-identity-${linkId}-${jobIdPart(resolverVersion)}`,
  identityResolveBatch: (linkIds: readonly string[], resolverVersion: string) => {
    const digest = createHash("sha256").update([...linkIds].sort().join("\n")).digest("hex").slice(0, 20);
    return `equity-research-identity-batch-${digest}-${jobIdPart(resolverVersion)}`;
  },
  secTickerSync: (day: string) => `equity-research-sec-tickers-${jobIdPart(day)}`,
  submissions: (issuerId: string, cursor: string) => `equity-research-submissions-${issuerId}-${jobIdPart(cursor)}`,
  companyFacts: (issuerId: string, version: string) => `equity-research-companyfacts-${issuerId}-${jobIdPart(version)}`,
  filingFetch: (filingId: string, policyVersion: string) => `equity-research-filing-${filingId}-${jobIdPart(policyVersion)}`,
  filingExtract: (documentId: string, version: string) => `equity-research-extract-${documentId}-${jobIdPart(version)}`,
  normalize: (issuerId: string, version: string) => `equity-research-normalize-${issuerId}-${jobIdPart(version)}`,
  metrics: (securityId: string, version: string) => `equity-research-metrics-${securityId}-${jobIdPart(version)}`,
  documentIndex: (documentId: string, version: string) => `equity-research-index-${documentId}-${jobIdPart(version)}`,
  brief: (briefId: string, generationId: string) => `equity-research-brief-${briefId}-${generationId}`,
  fx: (day: string) => `equity-research-fx-${jobIdPart(day)}`,
  reconcile: (bucket: string) => `equity-research-reconcile-${jobIdPart(bucket)}`,
  maintenance: (day: string) => `equity-research-maintenance-${jobIdPart(day)}`,
} as const;

export async function enqueueEquityResearchBrief(briefId: string, generationId: string): Promise<void> {
  await getQueue(queueNames.equityResearchBriefs).add(
    jobNames.equityResearchBriefGenerate,
    { briefId, generationId },
    {
      jobId: equityResearchJobIds.brief(briefId, generationId),
      attempts: 2,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: { age: 86_400, count: 1_000 },
      removeOnFail: { age: 1_209_600, count: 2_000 },
    },
  );
}
