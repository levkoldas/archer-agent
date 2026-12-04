/**
 * Contract/protocol capability registry (§31, §51). Capabilities describe the
 * application truthfully: functionality that exists on Robinhood Chain but is
 * not available to the current account/operator is represented explicitly
 * rather than hidden or faked. This is part of feature completeness.
 *
 * Two report builders are provided:
 *  - `buildCapabilityReport(chainId)` — static baseline used for offline/
 *    catalog contexts.
 *  - `buildDynamicCapabilityReport(chainId, facts)` — runtime report driven
 *    by operator configuration, provider preflight health and wallet facts.
 *    Every status decision is derived from `facts`; nothing is guessed.
 */
type CapabilityStatus =
  | "available"
  | "available_with_wallet"
  | "available_with_delegation"
  | "provider_config_required"
  | "eligibility_required"
  | "role_gated"
  | "documentation_required"
  | "temporarily_unavailable"
  | "disabled";

interface CapabilityEntry {
  capability: string;
  status: CapabilityStatus;
  /** Human-readable reason, never sensitive compliance data. */
  reason?: string;
  /** Minimum execution mode required. */
  requires?: "external_wallet" | "smart_account" | "delegated_session";
}

interface CapabilityReport {
  chainId: number;
  capabilities: CapabilityEntry[];
  generatedAt: string;
}

/**
 * Runtime facts that drive the dynamic capability report. Supplied by the
 * caller (web route) from operator configuration, the provider preflight
 * report (`runProviderPreflight` in preflight.ts) and the connected browser
 * wallet.
 */
interface CapabilityRuntimeFacts {
  operator: {
    alchemyApiKey: boolean;
    alchemyGasPolicy: boolean;
    uniswapApiKey: boolean;
    blockscout: boolean;
    lighter: boolean;
    arcusRead: boolean;
  };
  /** Provider preflight results: provider name → status. */
  health: Record<string, "ok" | "degraded" | "unavailable" | "unconfigured">;
  /** Browser wallet facts (optional — combined server-side). */
  wallet?: { eip5792: boolean; smartAccount: boolean };
}

type ProviderHealthStatus = CapabilityRuntimeFacts["health"][string];

function healthIs(health: CapabilityRuntimeFacts["health"], provider: string, status: ProviderHealthStatus): boolean {
  return health[provider] === status;
}

function baseChainCapabilities(chainId: number): CapabilityEntry[] {
  void chainId; // chain id reserved for chain-specific entries
  return [
    { capability: "network_status", status: "available" },
    { capability: "public_balances", status: "available" },
    { capability: "contract_reads", status: "available" },
    { capability: "transaction_lookup", status: "available" },
    { capability: "event_logs", status: "available" },
    { capability: "simulation", status: "available" },
    { capability: "gas_estimation", status: "available" },
    { capability: "native_transfer", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "erc20_transfer", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "erc20_approve", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "contract_deploy", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "contract_verify", status: "available" },
    { capability: "arbitrary_contract_call", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "eip5792_batch", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "erc4337", status: "available_with_wallet", requires: "smart_account" },
    { capability: "gas_sponsorship", status: "provider_config_required" },
    { capability: "erc20_gas_payments", status: "provider_config_required" },
    { capability: "delegated_automation", status: "available_with_delegation", requires: "delegated_session" },
  ];
}

function stockTokenCapabilities(): CapabilityEntry[] {
  return [
    { capability: "stock_token_reads", status: "available" },
    {
      capability: "stock_token_reference_prices",
      status: "available",
      reason: "Robinhood RHJ current reference quotes (bid/ask × currentMultiplier)",
    },
    {
      capability: "stock_token_dex_market_data",
      status: "available",
      reason: "DEX Screener selected-pair DEX execution-market data and embedded charts",
    },
    {
      capability: "stock_token_blockscout_data",
      status: "available",
      reason: "onchain contract/activity data through the Blockscout instance",
    },
    { capability: "stock_token_corporate_actions", status: "available" },
    {
      capability: "stock_token_primary_subscription",
      status: "role_gated",
      reason: "requires Authorised Participant credentials",
    },
    {
      capability: "stock_token_acquisition",
      status: "eligibility_required",
      reason: "subject to jurisdictional eligibility",
    },
    { capability: "stock_token_trading", status: "eligibility_required" },
    {
      capability: "stock_token_usdg_routing",
      status: "eligibility_required",
      reason: "Robinhood-native Stock Token ↔ USDG routing",
    },
  ];
}

function ecosystemCapabilities(chainId: number): CapabilityEntry[] {
  void chainId; // chain id reserved for chain-specific entries
  return [
    { capability: "swap_uniswap_v2", status: "provider_config_required", reason: "direct deployment sync pending" },
    { capability: "swap_uniswap_v3", status: "provider_config_required", reason: "direct deployment sync pending" },
    { capability: "swap_uniswap_v4", status: "provider_config_required", reason: "direct deployment sync pending" },
    { capability: "swap_uniswapx", status: "available_with_wallet", requires: "external_wallet" },
    {
      capability: "liquidity_v3",
      status: "provider_config_required",
      reason: "position manager deployment sync pending",
    },
    { capability: "liquidity_v4", status: "provider_config_required", reason: "pool manager deployment sync pending" },
    { capability: "bridge_arbitrum", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "bridge_relay", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "bridge_across", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "bridge_lifi", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "bridge_layerzero", status: "provider_config_required", reason: "deployment verification pending" },
    { capability: "bridge_ccip", status: "provider_config_required", reason: "lane directory resolution pending" },
    { capability: "morpho", status: "available_with_wallet", requires: "external_wallet" },
    { capability: "morpho_liquidation", status: "available_with_wallet", reason: "high-risk expert action" },
    {
      capability: "perps_lighter",
      status: "provider_config_required",
      reason: "Lighter API endpoint is required",
    },
    {
      capability: "perps_arcus",
      status: "documentation_required",
      reason: "no authoritative public integration surface",
    },
    { capability: "rialto_direct", status: "documentation_required", reason: "no documented Robinhood Chain venue" },
    { capability: "validator", status: "role_gated", reason: "requires allowlist + 1 WETH bond" },
    { capability: "security_council_signing", status: "role_gated" },
  ];
}

// ---------------------------------------------------------------------------
// Dynamic (runtime) capability decisions
// ---------------------------------------------------------------------------

function gasSponsorshipEntry(
  provider: "gas_sponsorship" | "erc20_gas_payments",
  facts: CapabilityRuntimeFacts,
): CapabilityEntry {
  const label = provider === "gas_sponsorship" ? "gas sponsorship" : "ERC-20 gas payments";
  if (!facts.operator.alchemyApiKey) {
    return {
      capability: provider,
      status: "disabled",
      reason: `Alchemy API key not configured (${label} unavailable)`,
    };
  }
  if (!facts.operator.alchemyGasPolicy) {
    return { capability: provider, status: "provider_config_required", reason: "ALCHEMY_GAS_POLICY_ID not configured" };
  }
  if (!healthIs(facts.health, "alchemy_wallet_apis", "ok")) {
    return { capability: provider, status: "provider_config_required", reason: "Alchemy wallet APIs preflight not ok" };
  }
  return {
    capability: provider,
    status: "available_with_wallet",
    requires: "smart_account",
    reason: `${label} via Alchemy gas manager policy`,
  };
}

function swapUniswapXEntry(facts: CapabilityRuntimeFacts): CapabilityEntry {
  if (!facts.operator.uniswapApiKey) {
    return {
      capability: "swap_uniswapx",
      status: "provider_config_required",
      reason: "UNISWAP_API_KEY not configured (app policy requires the key; public quotes are not accepted)",
    };
  }
  return { capability: "swap_uniswapx", status: "available_with_wallet", requires: "external_wallet" };
}

function deploymentSyncedEntry(capability: string, reason: string, facts: CapabilityRuntimeFacts): CapabilityEntry {
  if (healthIs(facts.health, "uniswap_deployments", "ok")) {
    return {
      capability,
      status: "available_with_wallet",
      requires: "external_wallet",
      reason: "deployment sync verified",
    };
  }
  return { capability, status: "provider_config_required", reason };
}

function bridgePublicEntry(capability: string, facts: CapabilityRuntimeFacts, healthKey: string): CapabilityEntry {
  if (!healthIs(facts.health, healthKey, "ok")) {
    return { capability, status: "provider_config_required", reason: `${healthKey} preflight not ok` };
  }
  return { capability, status: "available_with_wallet", requires: "external_wallet" };
}

function lighterEntry(facts: CapabilityRuntimeFacts): CapabilityEntry {
  if (!facts.operator.lighter) {
    return {
      capability: "perps_lighter",
      status: "provider_config_required",
      reason: "Lighter API endpoint is required",
    };
  }
  if (!healthIs(facts.health, "lighter", "ok")) {
    return { capability: "perps_lighter", status: "provider_config_required", reason: "lighter preflight not ok" };
  }
  return { capability: "perps_lighter", status: "available_with_wallet", requires: "external_wallet" };
}

function blockscoutDataEntry(facts: CapabilityRuntimeFacts): CapabilityEntry {
  if (!facts.operator.blockscout) {
    return {
      capability: "stock_token_blockscout_data",
      status: "disabled",
      reason: "Blockscout data source not configured",
    };
  }
  if (healthIs(facts.health, "blockscout", "unavailable")) {
    return {
      capability: "stock_token_blockscout_data",
      status: "provider_config_required",
      reason: "Blockscout preflight unavailable",
    };
  }
  return {
    capability: "stock_token_blockscout_data",
    status: "available",
    reason: "onchain contract/activity data via Blockscout",
  };
}

function arcusEntry(facts: CapabilityRuntimeFacts): CapabilityEntry {
  const readsAvailable = facts.operator.arcusRead && !healthIs(facts.health, "arcus", "unavailable");
  if (!readsAvailable) {
    return {
      capability: "perps_arcus",
      status: "documentation_required",
      reason: "Arcus reads not configured; execution requires official documentation",
    };
  }
  return {
    capability: "perps_arcus",
    status: "available",
    reason: "reads available; execution requires an implemented signing interface",
  };
}

function eip5792Entry(facts: CapabilityRuntimeFacts): CapabilityEntry {
  if (facts.wallet?.eip5792) {
    return {
      capability: "eip5792_batch",
      status: "available_with_wallet",
      requires: "external_wallet",
      reason: "wallet reports EIP-5792 support",
    };
  }
  return {
    capability: "eip5792_batch",
    status: "available_with_wallet",
    requires: "external_wallet",
    reason: "browser wallet capability detection at connect time",
  };
}

function erc4337Entry(facts: CapabilityRuntimeFacts): CapabilityEntry {
  if (facts.operator.alchemyApiKey && facts.wallet?.smartAccount) {
    return {
      capability: "erc4337",
      status: "available_with_wallet",
      requires: "smart_account",
      reason: "smart account via Alchemy",
    };
  }
  if (!facts.operator.alchemyApiKey) {
    return { capability: "erc4337", status: "provider_config_required", reason: "ALCHEMY_API_KEY not configured" };
  }
  return {
    capability: "erc4337",
    status: "provider_config_required",
    reason: "wallet does not report a smart account",
  };
}

/** Runtime capability entries derived from configuration + health + wallet. */
function dynamicEntries(facts: CapabilityRuntimeFacts): CapabilityEntry[] {
  return [
    gasSponsorshipEntry("gas_sponsorship", facts),
    gasSponsorshipEntry("erc20_gas_payments", facts),
    eip5792Entry(facts),
    erc4337Entry(facts),
    swapUniswapXEntry(facts),
    deploymentSyncedEntry("swap_uniswap_v2", "direct deployment sync pending", facts),
    deploymentSyncedEntry("swap_uniswap_v3", "direct deployment sync pending", facts),
    deploymentSyncedEntry("swap_uniswap_v4", "direct deployment sync pending", facts),
    deploymentSyncedEntry("liquidity_v3", "position manager deployment sync pending", facts),
    deploymentSyncedEntry("liquidity_v4", "pool manager deployment sync pending", facts),
    bridgePublicEntry("bridge_across", facts, "across"),
    bridgePublicEntry("bridge_lifi", facts, "lifi"),
    bridgePublicEntry("bridge_relay", facts, "relay"),
    lighterEntry(facts),
    arcusEntry(facts),
    blockscoutDataEntry(facts),
  ];
}

/**
 * Dynamic capability report (§31). Starts from the baseline entries and
 * overrides every capability whose availability is driven by operator
 * configuration, provider preflight health or wallet facts. `bridge_layerzero`
 * and `bridge_ccip` remain deployment-gated (provider_config_required) until
 * verified deployments are registered.
 */
export function buildDynamicCapabilityReport(
  chainId: number,
  facts: CapabilityRuntimeFacts,
): Promise<CapabilityReport> {
  const entries = new Map<string, CapabilityEntry>();
  for (const entry of [
    ...baseChainCapabilities(chainId),
    ...stockTokenCapabilities(),
    ...ecosystemCapabilities(chainId),
  ]) {
    entries.set(entry.capability, entry);
  }
  for (const entry of dynamicEntries(facts)) {
    entries.set(entry.capability, entry);
  }
  return Promise.resolve({
    chainId,
    capabilities: [...entries.values()],
    generatedAt: new Date().toISOString(),
  });
}
