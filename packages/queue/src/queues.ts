import { Queue, type JobsOptions } from "bullmq";
import { getEnv, QUEUE_KEY_PREFIX } from "@robinhood-agent/config";

/** Queue names per §15.6, §19. */
export const queueNames = {
  tokenAnalysis: "token-analysis",
  tokenAnalysisIndex: "token-analysis-index",
  automationEvaluation: "automation-evaluation",
  tradeReconciliation: "trade-reconciliation",
  emailDelivery: "email-delivery",
  conversationSummary: "conversation-summary",
  maintenance: "maintenance",
  chainReconciliation: "chain-reconciliation",
  chainRegistryRefresh: "chain-registry-refresh",
  chainUpgradeMonitor: "chain-upgrade-monitor",
  // Dedicated DEX market queue (concurrency 1): hourly discovery, minute
  // sampling and daily retention share one queue so they cannot burst the
  // DEX Screener provider (§18-§19).
  stockTokenDexMarket: "stock-token-dex-market",
  stockTokenRhjPrices: "stock-token-rhj-prices",
  equityResearch: "equity-research",
  equityResearchBriefs: "equity-research-briefs",
  // A2A protocol queues (§20.1): distinct concurrency/backoff/resource
  // profiles from the single-concurrency maintenance queue.
  a2aTaskExecution: "a2a-task-execution",
  a2aRemoteTaskSync: "a2a-remote-task-sync",
  a2aPushDelivery: "a2a-push-delivery",
  a2aMaintenance: "a2a-maintenance",
} as const;

type QueueName = (typeof queueNames)[keyof typeof queueNames];

/** Job names used by the worker processors. */
export const jobNames = {
  tokenAnalysisCollect: "token-analysis-collect",
  tokenAnalysisIndex: "token-analysis-index",
  tokenAnalysisReconcile: "token-analysis-reconcile",
  tokenAnalysisMaintenance: "token-analysis-maintenance",
  evaluateAutomation: "evaluate-automation",
  reconcileOrder: "reconcile-order",
  deliverEmail: "deliver-email",
  summarizeConversation: "summarize-conversation",
  reconcileTradeIntents: "reconcile-trade-intents",
  expireApprovals: "expire-approvals",
  maintenanceHousekeeping: "maintenance-housekeeping",
  rollupUsage: "rollup-usage",
  sweepMcpConnections: "sweep-mcp-connections",
  revalidateMcpConnection: "revalidate-mcp-connection",
  reconcileChainAction: "reconcile-chain-action",
  reconcileChainBridge: "reconcile-chain-bridge",
  refreshChainRegistries: "refresh-chain-registries",
  monitorChainUpgrades: "monitor-chain-upgrades",
  expireChainApprovals: "expire-chain-approvals",
  // DEX Screener market jobs (§19).
  refreshStockTokenDexPairs: "refresh-stock-token-dex-pairs",
  sampleStockTokenDexMarket: "sample-stock-token-dex-market",
  pruneStockTokenDexCandles: "prune-stock-token-dex-candles",
  sampleStockTokenRhjPrices: "sample-stock-token-rhj-prices",
  equityResearchAssetSync: "equity-research-asset-sync",
  equityResearchIdentityResolve: "equity-research-identity-resolve",
  equityResearchSecTickerSync: "equity-research-sec-ticker-sync",
  equityResearchSecSubmissionsSync: "equity-research-sec-submissions-sync",
  equityResearchSecCompanyFactsSync: "equity-research-sec-companyfacts-sync",
  equityResearchFilingFetch: "equity-research-filing-fetch",
  equityResearchFilingExtract: "equity-research-filing-extract",
  equityResearchNormalize: "equity-research-normalize",
  equityResearchMetricsRebuild: "equity-research-metrics-rebuild",
  equityResearchDocumentIndex: "equity-research-document-index",
  equityResearchBriefGenerate: "equity-research-brief-generate",
  equityResearchFxSync: "equity-research-fx-sync",
  equityResearchReconcile: "equity-research-reconcile",
  equityResearchMaintenance: "equity-research-maintenance",
  // A2A protocol jobs (§20.2).
  executeA2aTask: "execute-a2a-task",
  syncA2aRemoteTask: "sync-a2a-remote-task",
  deliverA2aPush: "deliver-a2a-push",
  maintainA2aConnection: "maintain-a2a-connection",
} as const;

export const bullmqPrefix = QUEUE_KEY_PREFIX.endsWith(":") ? QUEUE_KEY_PREFIX.slice(0, -1) : QUEUE_KEY_PREFIX;

const queues = new Map<QueueName, Queue>();

function defaultJobOptions(): JobsOptions {
  return {
    attempts: 1,
    removeOnComplete: { age: 86_400, count: 1_000 },
    removeOnFail: { age: 604_800, count: 2_000 },
  };
}

/**
 * BullMQ owns each producer connection and closes it with its Queue.
 * Producers don't buffer new commands during an outage: callers can record
 * pending work in PostgreSQL instead of waiting for the queue to reconnect.
 * Workers use their own blocking connections with `maxRetriesPerRequest:
 * null` (see apps/worker/src/index.ts).
 */
export function getQueue(name: QueueName): Queue {
  const current = queues.get(name);
  if (current) return current;
  const queue = new Queue(name, {
    connection: {
      url: getEnv().VALKEY_QUEUE_URL,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
    },
    prefix: bullmqPrefix,
    defaultJobOptions: defaultJobOptions(),
  });
  queues.set(name, queue);
  return queue;
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...queues.values()].map((queue) => queue.close()));
  queues.clear();
}
