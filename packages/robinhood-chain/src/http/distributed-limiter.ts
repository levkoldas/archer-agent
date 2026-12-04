import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { abortable } from "@robinhood-agent/cache";
/**
 * Distributed GCRA provider limiter (§42 of the Terminal spec). Replaces the
 * process-local token bucket for provider-account quotas: the limiter state
 * lives in the non-evicting queue Valkey so web, worker and A2A processes share
 * one budget and a process count can never multiply a provider allowance.
 *
 * Algorithm: GCRA (Generic Cell Rate Algorithm) implemented as one atomic
 * Lua script per evaluation. Each key holds the theoretical-arrival-time of
 * the next permitted cell; an idle limiter resets implicitly (TAT = max(TAT,
 * now)). Burst capacity is expressed as a time window (burst / rate).
 *
 * Properties:
 *  - one atomic evaluation per permit;
 *  - shared across processes through the shared Valkey key;
 *  - TTL on limiter state so idle keys expire;
 *  - exact retry delay returned by the script;
 *  - bounded caller wait with deadline/abort support;
 *  - jitter to avoid synchronized wakeups (thundering herd).
 *
 * Expiring quota records must not compete with evictable response bodies.
 */
import { providerRateLimitKey } from "@robinhood-agent/config";
import { getProviderLimiterRedis } from "@robinhood-agent/queue";

type LimiterRedis = ReturnType<typeof getProviderLimiterRedis>;
const readiness = new WeakMap<LimiterRedis, Promise<void>>();

async function readyLimiter(signal?: AbortSignal): Promise<LimiterRedis> {
  signal?.throwIfAborted();
  const redis = getProviderLimiterRedis();
  if (redis.status !== "ready") {
    let pending = readiness.get(redis);
    if (!pending) {
      pending = once(redis, "ready", { signal: AbortSignal.timeout(1_000) })
        .then(() => undefined)
        .finally(() => { readiness.delete(redis); });
      readiness.set(redis, pending);
    }
    await (signal ? abortable(pending, signal) : pending);
  }
  signal?.throwIfAborted();
  return redis;
}

const GCRA_SCRIPT = `
local cooldownMs = redis.call('PTTL', KEYS[2])
if cooldownMs == -1 then return redis.error_reply('Provider cooldown has no expiry') end
if cooldownMs > 0 then return {0, cooldownMs} end
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local incrementMs = tonumber(ARGV[1])
local burstMs = tonumber(ARGV[2])
local current = redis.call('GET', KEYS[1])
local tat = now
if current then
  tat = tonumber(current)
  if not tat or tat ~= tat or tat == math.huge or tat < 0 then return redis.error_reply('Malformed provider limiter state') end
end
local nextTat = math.max(tat, now) + incrementMs
if nextTat > now + burstMs then return {0, math.ceil(nextTat - burstMs - now)} end
redis.call('SET', KEYS[1], tostring(nextTat), 'PX', math.ceil(math.max(nextTat - now, burstMs) + 60000))
return {1, 0}
`;

const COOLDOWN_SCRIPT = `
local delayMs = tonumber(ARGV[1])
local remainingMs = redis.call('PTTL', KEYS[1])
if remainingMs < delayMs then redis.call('SET', KEYS[1], '1', 'PX', delayMs) end
return 1
`;

/** Honor a provider's 429 across all callers, not just the failed request. */
export async function deferProviderRequests(
  provider: string,
  operationClass: string,
  retryAfterMs: number,
  apiAccountId = "default",
): Promise<void> {
  const delayMs = Math.ceil(retryAfterMs);
  if (!Number.isSafeInteger(delayMs) || delayMs <= 0) throw new Error("Invalid provider cooldown");
  const key = `${providerRateLimitKey(provider, apiAccountId, operationClass)}:cooldown`;
  await (await readyLimiter()).eval(COOLDOWN_SCRIPT, 1, key, delayMs);
}

export interface DistributedRateLimitBudget {
  /** Permits per second (1/rate is the per-permit capacity increment). */
  ratePerSecond: number;
  /** Burst capacity in permits. */
  burst: number;
}

interface PermitDecision {
  allowed: boolean;
  /** Exact retry delay in milliseconds when denied. */
  retryAfterMs: number;
}

const jitter = (factorMs: number): number => Math.floor(Math.random() * factorMs);

/**
 * Atomically evaluate one permit against the shared limiter state.
 * `apiAccountId` defaults to "default"; callers with a distinct account key
 * (per-API-key account) must pass it so budgets stay account-scoped.
 */
async function acquirePermit(
  provider: string,
  operationClass: string,
  budget: DistributedRateLimitBudget,
  scope: string,
  signal: AbortSignal,
): Promise<PermitDecision> {
  if (!Number.isFinite(budget.ratePerSecond) || budget.ratePerSecond <= 0 || !Number.isSafeInteger(budget.burst) || budget.burst < 1) {
    throw new Error("Invalid provider rate-limit budget");
  }
  const redis = await readyLimiter(signal);
  const key = providerRateLimitKey(provider, scope, operationClass);
  const result = await abortable(
    redis.eval(GCRA_SCRIPT, 2, key, `${key}:cooldown`, 1000 / budget.ratePerSecond, 1000 * budget.burst / budget.ratePerSecond),
    signal,
  );
  signal.throwIfAborted();
  if (!Array.isArray(result) || (result[0] !== 0 && result[0] !== 1) || !Number.isFinite(Number(result[1])) || Number(result[1]) < 0) throw new Error("Invalid provider limiter result");
  const allowed = result[0] === 1;
  const retryAfterMs = allowed ? 0 : Math.ceil(Number(result[1]));
  return { allowed, retryAfterMs };
}

/**
 * Acquire a permit while waiting up to `timeoutMs` with jitter and abort
 * support. Throws `RateLimitWaitError` when the deadline expires.
 */
export async function waitForPermit(
  provider: string,
  operationClass: string,
  budget: DistributedRateLimitBudget,
  options: { apiAccountId?: string; timeoutMs?: number; abortSignal?: AbortSignal } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const deadline = performance.now() + timeoutMs;
  const timeout = AbortSignal.timeout(Math.max(0, Math.ceil(timeoutMs)));
  const signal = options.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout;
  try {
    for (;;) {
      if (performance.now() >= deadline) throw new RateLimitWaitError(provider, 0);
      const decision = await acquirePermit(provider, operationClass, budget, options.apiAccountId ?? "default", signal);
      if (performance.now() >= deadline) throw new RateLimitWaitError(provider, 0);
      if (decision.allowed) return;
      const remaining = deadline - performance.now();
      if (decision.retryAfterMs >= remaining) throw new RateLimitWaitError(provider, remaining);
      await sleep(Math.min(decision.retryAfterMs + jitter(25), remaining), undefined, { signal });
    }
  } catch (error) {
    options.abortSignal?.throwIfAborted();
    if (timeout.aborted) throw new RateLimitWaitError(provider, 0);
    throw error;
  }
}

export class RateLimitWaitError extends Error {
  constructor(
    readonly provider: string,
    readonly remainingMs: number,
  ) {
    super(`Provider ${provider} rate limit wait timed out`);
    this.name = "RateLimitWaitError";
  }
}
