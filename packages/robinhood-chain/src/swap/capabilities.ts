/**
 * Swap-provider capability model and terminal rate budgets (§11-§13, §42-§43
 * of the Terminal spec).
 *
 * The terminal supports only Uniswap (Trading API, UniswapX intent route and
 * direct v2/v3/v4 AMM quotes); no other execution provider is configured.
 *
 * Rate budgets are Archer's internal safety budgets — generally LOWER than
 * the account's contractual/provider maximum — and are enforced through the
 * shared cache-Valkey distributed limiter so a process count can never
 * multiply a provider quota.
 */
import { getEnv } from "@robinhood-agent/config";
import type { DistributedRateLimitBudget } from "../http/distributed-limiter.js";

/**
 * Internal safety budget for a provider, or null when the provider should not
 * be rate-limited (never the case for live providers — used for tests). The
 * defaults sit below documented provider limits to leave room for agent/tool
 * traffic and retries:
 *  - Uniswap Trading API free tier → 8 RPS / burst 16.
 */
export function providerRateBudget(
  provider: "uniswap" | "uniswapx",
): DistributedRateLimitBudget | null {
  const env = getEnv();
  switch (provider) {
    case "uniswap":
    case "uniswapx": {
      const configured = env.UNISWAP_TERMINAL_RPS_BUDGET;
      return { ratePerSecond: configured ?? 8, burst: Math.max(1, Math.ceil((configured ?? 8) * 2)) };
    }
  }
}

/** Operation classes the distributed limiter distinguishes (§42). */
export const PROVIDER_OPERATION_SWAP = "swap";
export const PROVIDER_OPERATION_RELAY = "relay";
export const PROVIDER_OPERATION_STATUS = "status";
