import { enqueueOverdueEvaluations, reconcileAutomationSchedulers } from "@robinhood-agent/automations";
import {
  enqueueStartupChainReconciliation,
  refreshChainContractsAndTokens,
  refreshStockTokenDexPairs,
  rebuildStocksOverviewCache,
  sampleStockTokenDexMarket,
  sampleStockTokenRhjPrices,
} from "@robinhood-agent/chain-service";
import { getEnv } from "@robinhood-agent/config";
import { IDENTITY_RESOLVER_VERSION } from "@robinhood-agent/equity-research";
import { equityResearchJobIds, getQueue, jobNames, queueNames } from "@robinhood-agent/queue";

import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "worker-schedulers" });

/** Restore due work independently of its periodic wakeup scheduler mirror. */
export async function repairAutomationScheduling(): Promise<void> {
  const [overdue, mirror] = await Promise.allSettled([enqueueOverdueEvaluations(), reconcileAutomationSchedulers()]);
  const failures: unknown[] = [];
  if (overdue.status === "fulfilled") log.info({ enqueued: overdue.value }, "overdue automation evaluations enqueued");
  else failures.push(overdue.reason);
  if (mirror.status === "fulfilled") log.info(mirror.value, "automation schedulers reconciled from PostgreSQL");
  else failures.push(mirror.reason);
  if (failures.length > 0) throw new AggregateError(failures, "Automation scheduling repair failed");
}

/** Periodic maintenance can retry failed repairs without holding worker startup. */
export async function runStartupReconciliation(): Promise<void> {
  const [automations, chain] = await Promise.allSettled([repairAutomationScheduling(), enqueueStartupChainReconciliation()]);
  if (automations.status === "rejected") log.error({ err: automations.reason }, "Startup automation repair failed; periodic repair will retry");
  if (chain.status === "rejected") log.error({ err: chain.reason }, "Startup chain reconciliation failed; periodic repair will retry");
  else log.info({ chainEnqueued: chain.value }, "non-terminal chain actions scheduled for reconciliation");
}

/**
 * Bootstrap the Stock Token market-data plane (§20):
 *  1. refresh canonical Stock Token registry (RHJ /assets -> chain_token_registry);
 *  2. sample RHJ current prices (authoritative reference pipeline);
 *  3. refresh the DEX Screener pair registry (full discovery);
 *  4. sample selected DEX markets;
 *  5. rebuild the unified Stocks overview cache.
 *
 * A DEX Screener outage must never prevent RHJ prices from becoming
 * available, and an RHJ outage must never prevent cached DEX market metadata
 * from being displayed: each step is guarded independently. There is no
 * Chainlink feed-directory or oracle-registry dependency.
 */
export async function bootstrapStockTokenMarketData(): Promise<void> {
  try {
    await refreshChainContractsAndTokens();
    log.info({}, "stock token registry refreshed for market-data bootstrap");
  } catch (error) {
    log.error({ err: error }, "stock token registry refresh failed; scheduled retries will continue");
  }

  try {
    const sweep = await sampleStockTokenRhjPrices();
    log.info(
      {
        skipped: sweep.skipped,
        reason: sweep.reason,
        tokensSeen: sweep.tokensSeen,
        quotesUpdated: sweep.quotesUpdated,
        individualFailures: sweep.individualFailures,
        referenceHealthy: sweep.referenceHealthy,
        referenceStale: sweep.referenceStale,
        referenceHalted: sweep.referenceHalted,
        referenceUnavailable: sweep.referenceUnavailable,
      },
      "initial stock token RHJ price sweep complete",
    );
  } catch (error) {
    log.error({ err: error }, "initial stock token RHJ price sweep failed; scheduled retries will continue");
  }

  try {
    const discovery = await refreshStockTokenDexPairs();
    log.info(
      {
        skipped: discovery.skipped,
        reason: discovery.reason,
        tokensSeen: discovery.tokensSeen,
        apiRequests: discovery.apiRequests,
        pairsSeen: discovery.pairsSeen,
        canonicalUsdGPairs: discovery.canonicalUsdGPairs,
        tokensWithEligiblePair: discovery.tokensWithEligiblePair,
        tokensWithoutPair: discovery.tokensWithoutPair,
        selectedPairs: discovery.selectedPairs,
        pairSwitches: discovery.pairSwitches,
      },
      "initial stock token DEX pair discovery complete",
    );
  } catch (error) {
    log.error({ err: error }, "initial stock token DEX pair discovery failed; scheduled retries will continue");
  }

  try {
    const sample = await sampleStockTokenDexMarket();
    log.info(
      {
        skipped: sample.skipped,
        reason: sample.reason,
        tokensSeen: sample.tokensSeen,
        batchRequests: sample.batchRequests,
        pairsUpdated: sample.pairsUpdated,
        missingSelectedPairs: sample.missingSelectedPairs,
      },
      "initial stock token DEX market sample complete",
    );
  } catch (error) {
    log.error({ err: error }, "initial stock token DEX market sample failed; scheduled retries will continue");
  }

  try {
    await rebuildStocksOverviewCache();
    log.info({}, "unified Stocks overview cache rebuilt after bootstrap");
  } catch (error) {
    log.error({ err: error }, "unified Stocks overview cache rebuild failed after bootstrap");
  }
}

/** Register the periodic maintenance Job Scheduler (cron, hourly). */
export async function registerMaintenanceScheduler(): Promise<void> {
  const queue = getQueue(queueNames.maintenance);
  await queue.upsertJobScheduler(
    "maintenance-mcp-connections",
    { every: getEnv().MCP_HEALTH_SWEEP_SECONDS * 1_000 },
    {
      name: jobNames.sweepMcpConnections,
      data: { kind: "mcp-health-sweep" },
    },
  );
  // Hourly email retention.
  await queue.upsertJobScheduler(
    "maintenance-hourly",
    { pattern: "0 * * * *", tz: "UTC" },
    {
      name: jobNames.maintenanceHousekeeping,
      data: { kind: "housekeeping" },
    },
  );
  await queue.upsertJobScheduler(
    "maintenance-email-outbox-replay",
    { every: 15_000 },
    { name: jobNames.maintenanceHousekeeping, data: { kind: "email-outbox-replay" }, opts: { removeOnComplete: true } },
  );
  await queue.upsertJobScheduler(
    "maintenance-reconcile-automations",
    { every: 60_000 },
    { name: jobNames.maintenanceHousekeeping, data: { kind: "reconcile-automations" }, opts: { removeOnComplete: true } },
  );
  // Replay the remaining outbox topics on the regular maintenance cadence.
  await queue.upsertJobScheduler(
    "maintenance-outbox-replay",
    { every: 5 * 60_000 },
    {
      name: jobNames.maintenanceHousekeeping,
      data: { kind: "outbox-replay" },
    },
  );
  // Stale-intent sweeps: re-arm reconciliation for trade/chain/bridge intents
  // whose retry chains exhausted, so unresolved intents never stall until a
  // worker restart (§23.4, §41.1).
  await queue.upsertJobScheduler(
    "maintenance-trade-reconcile",
    { every: 10 * 60_000 },
    {
      name: jobNames.maintenanceHousekeeping,
      data: { kind: "reconcile-trade-intents" },
    },
  );
  await queue.upsertJobScheduler(
    "maintenance-chain-reconcile",
    { every: 10 * 60_000 },
    {
      name: jobNames.maintenanceHousekeeping,
      data: { kind: "reconcile-chain-intents" },
    },
  );
  await queue.upsertJobScheduler(
    "maintenance-bridge-reconcile",
    { every: 5 * 60_000 },
    {
      name: jobNames.maintenanceHousekeeping,
      data: { kind: "reconcile-bridge-intents" },
    },
  );
  await queue.upsertJobScheduler(
    "maintenance-approvals",
    { pattern: "*/10 * * * *", tz: "UTC" },
    {
      name: jobNames.expireApprovals,
      data: { kind: "expire-approvals" },
    },
  );
  await queue.upsertJobScheduler(
    "maintenance-usage",
    { pattern: "15 0 * * *", tz: "UTC" },
    {
      name: jobNames.rollupUsage,
      data: { kind: "rollup-usage" },
      opts: { attempts: 3, backoff: { type: "exponential", delay: 60_000 } },
    },
  );
  log.info({}, "maintenance schedulers registered");
}

/**
 * Register Robinhood Chain periodic jobs (§41): registry refresh (hourly),
 * upgrade/notices monitor (hourly), and chain maintenance (approval expiry +
 * session expiry every 10 minutes).
 */
export async function registerChainSchedulers(): Promise<void> {
  const registryQueue = getQueue(queueNames.chainRegistryRefresh);
  await registryQueue.upsertJobScheduler(
    "chain-registry-hourly",
    { pattern: "30 * * * *", tz: "UTC" },
    {
      name: jobNames.refreshChainRegistries,
      data: { kind: "contracts" },
    },
  );
  const upgradeQueue = getQueue(queueNames.chainUpgradeMonitor);
  await upgradeQueue.upsertJobScheduler(
    "chain-upgrades-hourly",
    { pattern: "45 * * * *", tz: "UTC" },
    {
      name: jobNames.monitorChainUpgrades,
      data: {},
    },
  );
  const maintenanceQueue = getQueue(queueNames.maintenance);
  await maintenanceQueue.upsertJobScheduler(
    "chain-maintenance-10m",
    { pattern: "*/10 * * * *", tz: "UTC" },
    {
      name: jobNames.expireChainApprovals,
      data: { kind: "expire-chain-approvals" },
    },
  );
  log.info({}, "chain schedulers registered");
}

/**
 * Register the DEX Screener market schedulers (§18-§19): full pair discovery
 * and current-state sampling at configured intervals, and daily candle retention.
 * All three share the dedicated `stock-token-dex-market` queue with worker
 * concurrency 1. Fixed scheduler ids keep
 * duplicate workers/replicas reconciled to one scheduler; the Valkey locks
 * additionally guarantee a single sweep executes at a time.
 */
export async function registerStockTokenDexMarketSchedulers(): Promise<void> {
  const queue = getQueue(queueNames.stockTokenDexMarket);
  const env = getEnv();
  const discoveryMs = env.STOCK_TOKEN_DEX_DISCOVERY_SECONDS * 1_000;
  const sampleMs = env.STOCK_TOKEN_DEX_SAMPLE_SECONDS * 1_000;
  // Start one interval from now so the startup bootstrap is not repeated
  // immediately by the first sweep on a new queue.

  await queue.upsertJobScheduler(
    "stock-token-dex-pair-discovery-hourly",
    { every: discoveryMs, startDate: new Date(Date.now() + discoveryMs) },
    {
      name: jobNames.refreshStockTokenDexPairs,
      data: { chainId: 4663 },
    },
  );
  await queue.upsertJobScheduler(
    "stock-token-dex-market-sampler",
    { every: sampleMs, startDate: new Date(Date.now() + sampleMs) },
    {
      name: jobNames.sampleStockTokenDexMarket,
      data: { chainId: 4663 },
    },
  );
  await queue.upsertJobScheduler(
    "stock-token-dex-retention-daily",
    { pattern: "0 3 * * *", tz: "UTC" },
    {
      name: jobNames.pruneStockTokenDexCandles,
      data: { chainId: 4663 },
    },
  );
  log.info({ discoveryMs, sampleMs }, "stock token DEX market schedulers registered");
}

/** BullMQ schedules one successor when a sample starts, so slow sweeps cannot build a backlog. */
export async function registerStockTokenRhjPricesScheduler(): Promise<void> {
  const env = getEnv();
  const queue = getQueue(queueNames.stockTokenRhjPrices);
  const everyMs = env.STOCK_TOKEN_RHJ_PRICE_SAMPLE_SECONDS * 1_000;
  await queue.upsertJobScheduler(
    "stock-token-rhj-price-sampler",
    { every: everyMs, startDate: new Date(Date.now() + everyMs) },
    {
      name: jobNames.sampleStockTokenRhjPrices,
      data: { chainId: 4663 },
    },
  );
  log.info({ everyMs }, "stock token RHJ price scheduler registered");
}

/** Register provider-budgeted Equity Research orchestration. Provider-facing
 * work is only enqueued here; the dedicated worker/Valkey limiter owns all
 * upstream access. */
export async function registerEquityResearchSchedulers(): Promise<void> {
  const queue = getQueue(queueNames.equityResearch);
  const jobOptions = {
    attempts: 4,
    backoff: { type: "equity-research" as const },
    removeOnComplete: { age: 86_400, count: 5_000 },
    removeOnFail: { age: 1_209_600, count: 10_000 },
  };
  await queue.upsertJobScheduler(
    "equity-research-assets-hourly",
    { pattern: "35 * * * *", tz: "UTC" },
    {
      name: jobNames.equityResearchAssetSync,
      data: { sourceVersion: IDENTITY_RESOLVER_VERSION },
      opts: jobOptions,
    },
  );
  await queue.upsertJobScheduler(
    "equity-research-reconcile-15m",
    { pattern: "*/15 * * * *", tz: "UTC" },
    { name: jobNames.equityResearchReconcile, data: {}, opts: jobOptions },
  );
  await queue.upsertJobScheduler(
    "equity-research-sec-tickers-weekly",
    { pattern: "10 2 * * 0", tz: "UTC" },
    { name: jobNames.equityResearchSecTickerSync, data: {}, opts: jobOptions },
  );
  await queue.upsertJobScheduler(
    "equity-research-fx-daily",
    { pattern: "30 16 * * 1-5", tz: "UTC" },
    { name: jobNames.equityResearchFxSync, data: {}, opts: jobOptions },
  );
  await queue.upsertJobScheduler(
    "equity-research-maintenance-daily",
    { pattern: "20 4 * * *", tz: "UTC" },
    { name: jobNames.equityResearchMaintenance, data: {}, opts: jobOptions },
  );

  const day = new Date().toISOString().slice(0, 10);
  await Promise.all([
    queue.add(
      jobNames.equityResearchAssetSync,
      { sourceVersion: IDENTITY_RESOLVER_VERSION },
      { ...jobOptions, jobId: equityResearchJobIds.assetSync(`startup-${IDENTITY_RESOLVER_VERSION}`) },
    ),
    queue.add(
      jobNames.equityResearchSecTickerSync,
      {},
      { ...jobOptions, jobId: equityResearchJobIds.secTickerSync(`${day}-startup-${IDENTITY_RESOLVER_VERSION}`) },
    ),
    queue.add(
      jobNames.equityResearchReconcile,
      {},
      { ...jobOptions, jobId: equityResearchJobIds.reconcile(`${day}-startup`) },
    ),
    queue.add(jobNames.equityResearchFxSync, {}, { ...jobOptions, jobId: equityResearchJobIds.fx(day) }),
  ]);
  log.info({}, "equity research schedulers registered");
}

/**
 * A2A schedulers (§20.5): expired task-lease recovery, due Agent Card
 * revalidation, credential-expiry review, stale outbound task sync, push
 * retry/dead-letter maintenance, retention purge, and staged-auth expiry.
 */
export async function registerA2aSchedulers(): Promise<void> {
  const maintenanceQueue = getQueue(queueNames.a2aMaintenance);
  const jobOptions = { removeOnComplete: 1_000, removeOnFail: 2_000 };

  // Lease recovery: re-enqueue expired nonterminal tasks on a schedule.
  await maintenanceQueue.upsertJobScheduler(
    "a2a-lease-recovery",
    { every: 60_000 },
    { name: "a2a-lease-recovery", data: {}, opts: jobOptions },
  );
  // Scan frequently for new work; the connection's last check determines its interval.
  await maintenanceQueue.upsertJobScheduler(
    "a2a-card-revalidation",
    { every: 60_000 },
    { name: "a2a-card-revalidation", data: {}, opts: jobOptions },
  );
  // Credential-expiry review.
  await maintenanceQueue.upsertJobScheduler(
    "a2a-credential-review",
    { every: 3_600_000 },
    { name: "a2a-credential-review", data: {}, opts: jobOptions },
  );
  // Staged OAuth state expiry.
  await maintenanceQueue.upsertJobScheduler(
    "expire-a2a-staged-auth",
    { every: 300_000 },
    { name: "expire-a2a-staged-auth", data: {}, opts: jobOptions },
  );
  // Stale outbound task sync (no push / missed notifications).
  await maintenanceQueue.upsertJobScheduler(
    "a2a-stale-outbound-sync",
    { every: 120_000 },
    { name: "a2a-stale-outbound-sync", data: {}, opts: jobOptions },
  );
  // Push retry/dead-letter maintenance backstop.
  await maintenanceQueue.upsertJobScheduler(
    "a2a-push-retry",
    { every: 300_000 },
    { name: "a2a-push-retry", data: {}, opts: jobOptions },
  );
  // Bounded expiry batches; the task's children are deleted by their foreign keys.
  await maintenanceQueue.upsertJobScheduler(
    "a2a-retention-purge",
    { every: 3_600_000 },
    { name: "a2a-retention-purge", data: {}, opts: jobOptions },
  );
  log.info({}, "a2a schedulers registered");
}

/** Interactive outbox recovery is isolated from potentially long history slices. */
export async function registerTokenAnalysisSchedulers(): Promise<void> {
  await getQueue(queueNames.tokenAnalysis).upsertJobScheduler(
    "token-analysis-replay",
    { every: 5000 },
    { name: jobNames.tokenAnalysisReconcile, data: {}, opts: { removeOnComplete: 10, removeOnFail: 20 } },
  );
  await getQueue(queueNames.tokenAnalysisIndex).upsertJobScheduler(
    "token-analysis-maintenance",
    { every: 3600000 },
    { name: jobNames.tokenAnalysisMaintenance, data: {}, opts: { removeOnComplete: 10, removeOnFail: 20 } },
  );
}
