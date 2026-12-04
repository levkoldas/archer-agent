/**
 * Startup provider preflight service (§43). Runs independent, read-only
 * connectivity checks against every configured provider and caches the result
 * in-process for 60 seconds (`getCachedPreflight`). Checks never write,
 * never log or surface secrets, and fail closed: an error in one check never
 * affects the others. Persistence is owned by the integration layer — this
 * service never writes to a database.
 *
 * Each check carries an 8s budget (`AbortSignal.timeout` for HTTP checks, a
 * race-based timeout for viem client calls). Optional providers that are not
 * configured report `ok: true, detail: "unconfigured"`; a check reports
 * `ok: false` only when required configuration is missing or the endpoint is
 * unreachable/unhealthy.
 */
import { getEthereumClients, getRobinhoodChainClients } from "./networks.js";
import { ROBINHOOD_CHAIN_USDG, ROBINHOOD_CHAIN_WETH } from "./contracts.js";
import { blockscoutBlockNumber, blockscoutRpcUrl } from "./blockscout/index.js";

interface ProviderPreflightCheck {
  provider: string;
  ok: boolean;
  detail?: string;
  checkedAt: string;
}

export interface ProviderPreflightReport {
  checks: ProviderPreflightCheck[];
  generatedAt: string;
  ok: boolean;
}

const CHECK_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 60_000;

/** Schema-defaulted provider base URLs (mirrors @robinhood-agent/config env). */
const UNISWAP_API_URL_DEFAULT = "https://trade-api.gateway.uniswap.org/v1";

/**
 * Read a single configuration value. Reads process.env directly so provider
 * health is never coupled to unrelated required app configuration; empty
 * values are treated as unset.
 */
function envVar(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function checkResult(provider: string, ok: boolean, detail?: string): ProviderPreflightCheck {
  return {
    provider,
    ok,
    ...(detail !== undefined ? { detail } : {}),
    checkedAt: new Date().toISOString(),
  };
}

/** Apply an 8s budget to a non-fetch promise (viem client calls). */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("preflight check timed out")), ms);
      timer.unref?.();
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

/** Robinhood Chain public RPC answers for chain 4663. */
async function checkAlchemyRhRpc(): Promise<ProviderPreflightCheck> {
  if (!envVar("ROBINHOOD_CHAIN_RPC_URL")) {
    return checkResult("alchemy_rh_rpc", true, "unconfigured");
  }
  try {
    const chainId = await withTimeout(getRobinhoodChainClients().public.getChainId(), CHECK_TIMEOUT_MS);
    return checkResult(
      "alchemy_rh_rpc",
      chainId === 4663,
      chainId === 4663 ? "chain 4663" : `unexpected chain ${chainId}`,
    );
  } catch {
    return checkResult("alchemy_rh_rpc", false, "RPC unreachable or timed out");
  }
}

/** WebSocket round trip on the configured Robinhood Chain WS endpoint. */
async function checkAlchemyRhWs(): Promise<ProviderPreflightCheck> {
  if (!envVar("ROBINHOOD_CHAIN_WS_URL")) {
    return checkResult("alchemy_rh_ws", true, "unconfigured");
  }
  try {
    const realtime = getRobinhoodChainClients().realtime;
    if (!realtime) {
      return checkResult("alchemy_rh_ws", false, "no websocket client for configured WS URL");
    }
    const block = await withTimeout(realtime.getBlockNumber({ cacheTime: 0 }), CHECK_TIMEOUT_MS);
    return checkResult("alchemy_rh_ws", true, `block ${block.toString()}`);
  } catch {
    return checkResult("alchemy_rh_ws", false, "WS round trip failed or timed out");
  }
}

/** Archive RPC read when an archive endpoint is configured. */
async function checkAlchemyArchive(): Promise<ProviderPreflightCheck> {
  if (!envVar("ROBINHOOD_CHAIN_ARCHIVE_RPC_URL")) {
    return checkResult("alchemy_archive", true, "unconfigured");
  }
  try {
    const block = await withTimeout(
      getRobinhoodChainClients().archive.getBlockNumber({ cacheTime: 0 }),
      CHECK_TIMEOUT_MS,
    );
    return checkResult("alchemy_archive", true, `block ${block.toString()}`);
  } catch {
    return checkResult("alchemy_archive", false, "archive RPC unreachable or timed out");
  }
}

/** Ethereum mainnet RPC (L1 parent) answers for chain 1. */
async function checkEthereumRpc(): Promise<ProviderPreflightCheck> {
  if (!envVar("ETHEREUM_RPC_URL")) {
    return checkResult("ethereum_rpc", true, "unconfigured");
  }
  try {
    const chainId = await withTimeout(getEthereumClients().public.getChainId(), CHECK_TIMEOUT_MS);
    return checkResult("ethereum_rpc", chainId === 1, chainId === 1 ? "chain 1" : `unexpected chain ${chainId}`);
  } catch {
    return checkResult("ethereum_rpc", false, "Ethereum RPC unreachable or timed out");
  }
}

/** Reown project id presence (wallet connectivity fails closed without it). */
function checkReownConfig(): ProviderPreflightCheck {
  const configured = Boolean(envVar("NEXT_PUBLIC_REOWN_PROJECT_ID"));
  return checkResult(
    "reown_config",
    configured,
    configured ? "project id configured" : "NEXT_PUBLIC_REOWN_PROJECT_ID not configured",
  );
}

/**
 * Alchemy wallet APIs (smart accounts, gas manager). Chain 4663 support is
 * exercised by `alchemy_rh_rpc`; `getSupportedChainIds` from @alchemy/common
 * is not importable from this package, so the key presence is checked here.
 */
function checkAlchemyWalletApis(): ProviderPreflightCheck {
  const configured = Boolean(envVar("ALCHEMY_API_KEY"));
  if (!configured) {
    return checkResult("alchemy_wallet_apis", false, "ALCHEMY_API_KEY not configured");
  }
  return checkResult("alchemy_wallet_apis", true, "Alchemy API key configured (chain 4663 support via alchemy_rh_rpc)");
}

/** Gas manager policy presence when the Alchemy key is set. */
function checkGasManager(): ProviderPreflightCheck {
  if (!envVar("ALCHEMY_API_KEY")) {
    return checkResult("gas_manager", true, "unconfigured");
  }
  const policy = Boolean(envVar("ALCHEMY_GAS_POLICY_ID"));
  return checkResult("gas_manager", policy, policy ? "gas policy configured" : "ALCHEMY_GAS_POLICY_ID not configured");
}

/** Uniswap Trading API current quote schema on Robinhood Chain. */
async function checkUniswap(): Promise<ProviderPreflightCheck> {
  const apiKey = envVar("UNISWAP_API_KEY");
  if (!apiKey) return checkResult("uniswap", true, "unconfigured");
  try {
    const baseUrl = envVar("UNISWAP_API_URL") ?? UNISWAP_API_URL_DEFAULT;
    const body = {
      tokenIn: ROBINHOOD_CHAIN_WETH,
      tokenOut: ROBINHOOD_CHAIN_USDG,
      tokenInChainId: 4663,
      tokenOutChainId: 4663,
      amount: "1000000000000000",
      type: "EXACT_INPUT",
      swapper: "0x0000000000000000000000000000000000000001",
      routingPreference: "BEST_PRICE",
      autoSlippage: "DEFAULT",
    };
    const response = await fetch(`${baseUrl}/quote`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-api-key": apiKey,
        "x-permit2-disabled": "true",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    const text = await response.text().catch(() => "");
    return checkResult(
      "uniswap",
      response.ok,
      response.ok ? "current Trading API quote accepted" : `Trading API HTTP ${response.status}: ${text.slice(0, 120)}`,
    );
  } catch {
    return checkResult("uniswap", false, "Trading API unreachable or timed out");
  }
}

/** Blockscout instance ETH-compatible JSON-RPC endpoint (free onchain data source). */
async function checkBlockscout(): Promise<ProviderPreflightCheck> {
  try {
    const block = await withTimeout(blockscoutBlockNumber(), CHECK_TIMEOUT_MS);
    return checkResult("blockscout", true, `block ${block.toString()} via ${blockscoutRpcUrl()}`);
  } catch {
    return checkResult("blockscout", false, "Blockscout RPC unreachable or timed out");
  }
}

/** Robinhood Financial JSON (RHJ) public assets endpoint. */
async function checkRhj(): Promise<ProviderPreflightCheck> {
  try {
    const response = await fetch("https://api.robinhood.com/rhj/assets", {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!response.ok) {
      return checkResult("rhj", false, `RHJ returned HTTP ${response.status}`);
    }
    const payload = await response.json();
    const ok = Array.isArray(payload) || (typeof payload === "object" && payload !== null);
    return checkResult("rhj", ok, ok ? "assets endpoint ok" : "unexpected payload shape");
  } catch {
    return checkResult("rhj", false, "RHJ unreachable or timed out");
  }
}

/** Check the configured Lighter markets endpoint. */
async function checkLighter(): Promise<ProviderPreflightCheck> {
  const apiUrl = envVar("LIGHTER_API_URL");
  if (!apiUrl) {
    return checkResult("lighter", true, "unconfigured");
  }
  try {
    const response = await fetch(`${apiUrl}/api/v1/markets`, {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    return checkResult("lighter", response.ok, response.ok ? "markets endpoint ok" : `HTTP ${response.status}`);
  } catch {
    return checkResult("lighter", false, "lighter unreachable or timed out");
  }
}

/** Check the configured Arcus markets endpoint. */
async function checkArcus(): Promise<ProviderPreflightCheck> {
  const apiUrl = envVar("ARCUS_API_URL");
  if (!apiUrl) {
    return checkResult("arcus", true, "unconfigured");
  }
  try {
    const response = await fetch(`${apiUrl}/api/v1/markets`, {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    return checkResult("arcus", response.ok, response.ok ? "markets endpoint ok" : `HTTP ${response.status}`);
  } catch {
    return checkResult("arcus", false, "arcus unreachable or timed out");
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

let cached: { report: ProviderPreflightReport; at: number } | null = null;

/** Cached preflight report within the 60s TTL, or null when stale/unset. */
export function getCachedPreflight(): ProviderPreflightReport | null {
  if (!cached) return null;
  if (Date.now() - cached.at > CACHE_TTL_MS) return null;
  return cached.report;
}

/** Run every provider check (read-only) and cache the report for 60s. */
export async function runProviderPreflight(): Promise<ProviderPreflightReport> {
  const checks = await Promise.all([
    checkAlchemyRhRpc(),
    checkAlchemyRhWs(),
    checkAlchemyArchive(),
    checkEthereumRpc(),
    Promise.resolve(checkReownConfig()),
    Promise.resolve(checkAlchemyWalletApis()),
    Promise.resolve(checkGasManager()),
    checkUniswap(),
    checkBlockscout(),
    checkRhj(),
    checkLighter(),
    checkArcus(),
  ]);
  const report: ProviderPreflightReport = {
    checks,
    generatedAt: new Date().toISOString(),
    ok: checks.every((check) => check.ok),
  };
  cached = { report, at: Date.now() };
  return report;
}
