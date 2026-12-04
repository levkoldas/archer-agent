import { Worker, UnrecoverableError, type Processor, type WorkerOptions } from "bullmq";
import { ModelRegistryService } from "@robinhood-agent/agent";
import { closeDatabase } from "@robinhood-agent/db";
import { assertSecEdgarRuntimeContact, getEnv, loadProviderFile } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { recordTokenLaunchAttestationMetric } from "@robinhood-agent/chain-service";
import {
  TOKEN_LAUNCH_DEPLOYMENT,
  attestTokenLaunchDeployment,
  getRobinhoodChainClients,
} from "@robinhood-agent/robinhood-chain";
import { bullmqPrefix, closeQueues, closeValkeyConnections, getQueueRedis, jobNames, queueNames } from "@robinhood-agent/queue";
import { processEvaluateAutomation } from "./processors/automation.js";
import { processDeliverEmail } from "./processors/email.js";
import { processMaintenance } from "./processors/maintenance.js";
import { processReconcileOrder } from "./processors/reconciliation.js";
import { processSummarizeConversation } from "./processors/summary.js";
import { processReconcileChainAction, processReconcileChainBridge } from "./processors/chain-reconciliation.js";
import { processRefreshChainRegistries } from "./processors/chain-registry.js";
import { processMonitorChainUpgrades } from "./processors/chain-upgrade.js";
import {
  processPruneStockTokenDexCandles,
  processRefreshStockTokenDexPairs,
  processSampleStockTokenDexMarket,
} from "./processors/stock-token-dex-market.js";
import { processSampleStockTokenRhjPrices } from "./processors/stock-token-rhj-prices.js";
import {
  equityResearchBackoffStrategy,
  processEquityResearch,
  processEquityResearchBrief,
} from "./processors/equity-research.js";
import {
  bootstrapStockTokenMarketData,
  registerA2aSchedulers,
  registerChainSchedulers,
  registerEquityResearchSchedulers,
  registerMaintenanceScheduler,
  registerStockTokenDexMarketSchedulers,
  registerStockTokenRhjPricesScheduler,
  registerTokenAnalysisSchedulers,
  runStartupReconciliation,
} from "./schedulers.js";
import { processA2aTask } from "./processors/a2a-task.js";
import { processA2aRemoteSync } from "./processors/a2a-remote-sync.js";
import { processA2aPush } from "./processors/a2a-push.js";
import { processA2aMaintenance } from "./processors/a2a-maintenance.js";
import { processTokenAnalysis } from "./processors/token-analysis.js";

const logger = createLogger({ service: "worker" });
const workers: Worker[] = [];
let shuttingDown = false;

function startWorker(
  name: string,
  processor: Processor,
  opts: Pick<WorkerOptions, "concurrency" | "settings">,
): void {
  const worker = new Worker(name, processor, {
    connection: getQueueRedis(),
    prefix: bullmqPrefix,
    ...opts,
  });
  worker.on("failed", (job, error) => {
    logger.error({ err: error, queue: name, jobId: job?.id, jobName: job?.name }, "background job failed");
  });
  worker.on("error", (error) => {
    logger.error({ err: error, queue: name }, "worker error");
  });
  worker.on("completed", (job) => {
    logger.debug({ queue: name, jobId: job.id, jobName: job.name }, "background job completed");
  });
  workers.push(worker);
}

type WorkerRole = "critical" | "market" | "research" | "analysis" | "all";

/** Role predicate: `all` runs every workload (§85 of the Terminal spec). */
function runsRole(role: Exclude<WorkerRole, "all">, current: WorkerRole): boolean {
  return current === "all" || current === role;
}

/**
 * Worker startup (§23.1, §20, §85 of the Terminal spec): validate config,
 * open connections, reconcile Job Schedulers from PostgreSQL, enqueue overdue
 * evaluations, run the Stock Token market-data bootstrap, and start only the
 * queues owned by this worker role. `all` runs every workload in one process.
 */
async function startWorkers(): Promise<void> {
  const env = getEnv();
  const role: WorkerRole = env.WORKER_ROLE;
  if (runsRole("research", role)) assertSecEdgarRuntimeContact(env);
  if (runsRole("research", role)) {
    new ModelRegistryService(loadProviderFile()).configured({ structuredOutputs: true, minContextWindow: 16_000 });
  }
  if (runsRole("critical", role)) {
    try {
      const attestation = await attestTokenLaunchDeployment(getRobinhoodChainClients().public, {
        force: true,
        cacheMs: env.TOKEN_LAUNCH_ATTESTATION_CACHE_SECONDS * 1_000,
      });
      await recordTokenLaunchAttestationMetric("success", "all").catch(() => undefined);
      logger.info(
        {
          chainId: TOKEN_LAUNCH_DEPLOYMENT.chainId,
          registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
          blockNumber: attestation.blockNumber.toString(),
          blockHash: attestation.blockHash,
        },
        "Token launch deployment attested at worker startup",
      );
    } catch (error) {
      await recordTokenLaunchAttestationMetric("failure", "all").catch(() => undefined);
      logger.error(
        { err: error, chainId: TOKEN_LAUNCH_DEPLOYMENT.chainId, registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId },
        "Token launch startup attestation failed; reconciliation remains active and preparation remains fail-closed",
      );
    }
  }
  if (runsRole("critical", role)) await runStartupReconciliation();
  if (runsRole("analysis", role)) await registerTokenAnalysisSchedulers();
  if (runsRole("market", role)) {
    // Zero-Chainlink bootstrap: canonical registry -> RHJ reference prices ->
    // DEX Screener discovery/sample -> unified overview cache.
    await bootstrapStockTokenMarketData();
    await registerStockTokenDexMarketSchedulers();
    await registerStockTokenRhjPricesScheduler();
  }
  if (runsRole("critical", role)) {
    await registerMaintenanceScheduler();
    await registerChainSchedulers();
    await registerA2aSchedulers();
  }
  if (runsRole("research", role)) {
    await registerEquityResearchSchedulers();
  }

  if (shuttingDown) return;

  if (runsRole("analysis", role)) {
    startWorker(queueNames.tokenAnalysis, processTokenAnalysis, { concurrency: env.TOKEN_ANALYSIS_CONCURRENCY });
    startWorker(queueNames.tokenAnalysisIndex, processTokenAnalysis, { concurrency: env.TOKEN_ANALYSIS_INDEX_CONCURRENCY });
  }

  if (runsRole("critical", role)) {
    startWorker(queueNames.automationEvaluation, processEvaluateAutomation, { concurrency: 2 });
    startWorker(queueNames.tradeReconciliation, processReconcileOrder, { concurrency: 2 });
    startWorker(queueNames.emailDelivery, processDeliverEmail, { concurrency: 1 });
    startWorker(queueNames.conversationSummary, processSummarizeConversation, { concurrency: 1 });
    startWorker(queueNames.maintenance, processMaintenance, { concurrency: 1 });
    startWorker(queueNames.chainReconciliation, (job) => {
      switch (job.name) {
        case jobNames.reconcileChainBridge:
          return processReconcileChainBridge(job);
        case jobNames.reconcileChainAction:
          return processReconcileChainAction(job);
        default:
          throw new UnrecoverableError(`Unknown chain reconciliation job: ${job.name}`);
      }
    }, { concurrency: 2 });
    startWorker(queueNames.chainRegistryRefresh, processRefreshChainRegistries, { concurrency: 1 });
    startWorker(queueNames.chainUpgradeMonitor, processMonitorChainUpgrades, { concurrency: 1 });
    startWorker(queueNames.a2aTaskExecution, processA2aTask, { concurrency: 2 });
    startWorker(queueNames.a2aRemoteTaskSync, processA2aRemoteSync, { concurrency: 2 });
    startWorker(queueNames.a2aPushDelivery, processA2aPush, { concurrency: 4 });
    startWorker(queueNames.a2aMaintenance, processA2aMaintenance, { concurrency: 1 });
  }

  if (runsRole("market", role)) {
    // One worker slot for discovery, sampling and retention; RHJ live quotes
    // have their own queue so they do not wait for a DEX sweep.
    startWorker(queueNames.stockTokenDexMarket, (job) => {
      switch (job.name) {
        case jobNames.refreshStockTokenDexPairs:
          return processRefreshStockTokenDexPairs(job);
        case jobNames.pruneStockTokenDexCandles:
          return processPruneStockTokenDexCandles(job);
        case jobNames.sampleStockTokenDexMarket:
          return processSampleStockTokenDexMarket(job);
        default:
          throw new UnrecoverableError(`Unknown Stock Token DEX job: ${job.name}`);
      }
    }, { concurrency: 1 });
    startWorker(queueNames.stockTokenRhjPrices, processSampleStockTokenRhjPrices, { concurrency: 1 });
  }

  if (runsRole("research", role)) {
    startWorker(queueNames.equityResearch, processEquityResearch, {
      concurrency: 2,
      settings: { backoffStrategy: equityResearchBackoffStrategy },
    });
    startWorker(queueNames.equityResearchBriefs, processEquityResearchBrief, {
      concurrency: 1,
      settings: { backoffStrategy: equityResearchBackoffStrategy },
    });
  }
  logger.info(
    {
      role,
      queues: workers.map((worker) => worker.name),
    },
    "worker started",
  );
}

async function shutdown(signal: string, exitCode: number): Promise<never> {
  logger.info({ signal }, "worker shutting down; pausing queue intake and draining active jobs");
  const resources = await Promise.allSettled(workers.map((worker) => worker.close()));
  resources.push(...await Promise.allSettled([closeQueues(), closeValkeyConnections(), closeDatabase()]));
  for (const result of resources) {
    if (result.status === "rejected") {
      logger.error({ err: result.reason }, "worker resource close failed during shutdown");
      exitCode = 1;
    }
  }
  logger.info({ exitCode }, "worker shutdown complete");
  process.exit(exitCode);
}

const startup = startWorkers();
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void startup.then(
      () => shutdown(signal, 0),
      () => shutdown(signal, 1),
    );
  });
}

void startup.catch((error: unknown) => {
  logger.fatal({ err: error }, "worker failed during startup");
  if (shuttingDown) return;
  shuttingDown = true;
  void shutdown("startup-error", 1);
});
