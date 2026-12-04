import { Redis as IORedis } from "ioredis";
import { getEnv } from "@robinhood-agent/config";

let queueRedis: IORedis | undefined;
let cacheRedis: IORedis | undefined;
let readCacheRedis: IORedis | undefined;
let providerLimiterRedis: IORedis | undefined;

function boundedConnection(url: string, commandTimeout = 150): IORedis {
  const client = new IORedis(url, {
    connectTimeout: 1_000, commandTimeout, maxRetriesPerRequest: 1,
    enableOfflineQueue: false, autoResendUnfulfilledCommands: false,
    retryStrategy: times => Math.min(times * 250, 5_000),
  });
  client.on("error", () => { /* Commands surface failures; optional reads check readiness. */ });
  return client;
}

/** Best-effort responses only. Never use for OAuth, approvals, locks or quotas. */
export function getReadCacheRedis(): IORedis {
  return readCacheRedis ??= boundedConnection(getEnv().VALKEY_CACHE_URL);
}

/** Required quota state lives on noeviction storage; outages fail closed. */
export function getProviderLimiterRedis(): IORedis {
  // Quota checks are mandatory and may contend with queue scripts. Give
  // them a bounded second; the optional response-cache budget is only 150ms.
  return providerLimiterRedis ??= boundedConnection(getEnv().VALKEY_QUEUE_URL, 1_000);
}

/**
 * BullMQ worker connection: indefinite retries so workers never drop jobs on
 * transient Redis failures (§15.5).
 */
function createQueueWorkerConnection(): IORedis {
  queueRedis ??= new IORedis(getEnv().VALKEY_QUEUE_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });
  return queueRedis;
}

/**
 * Ephemeral cache/rate-limit/OAuth-state connection (§15.1).
 */
function createCacheConnection(): IORedis {
  cacheRedis ??= new IORedis(getEnv().VALKEY_CACHE_URL, {
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
    lazyConnect: true,
  });
  return cacheRedis;
}

export function getQueueRedis(): IORedis {
  return createQueueWorkerConnection();
}

export function getCacheRedis(): IORedis {
  return createCacheConnection();
}

async function ensureConnected(client: IORedis): Promise<void> {
  if (client.status === "wait") await client.connect();
}

export async function checkValkey(): Promise<void> {
  const queue = createQueueWorkerConnection();
  const cache = createCacheConnection();
  await Promise.all([ensureConnected(queue), ensureConnected(cache)]);
  await Promise.all([queue.ping(), cache.ping()]);
}

export async function closeValkeyConnections(): Promise<void> {
  readCacheRedis?.disconnect();
  providerLimiterRedis?.disconnect();
  readCacheRedis = undefined;
  providerLimiterRedis = undefined;
  if (queueRedis) await queueRedis.quit();
  if (cacheRedis) await cacheRedis.quit();
  queueRedis = undefined;
  cacheRedis = undefined;
}
