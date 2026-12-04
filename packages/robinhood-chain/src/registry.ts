/**
 * Official Robinhood Chain contract registry (§6). All protocol constants are
 * centralized here with provenance; application code never scatters addresses.
 *
 * On refresh: verify non-empty bytecode, resolve proxies, compare expected
 * implementations where known, and quarantine mutation adapters when an
 * unexpected deployment change is detected (§15.7, §42).
 */
import { getAddress, keccak256, type Address, type Hex } from "viem";
import { readContractBytecode, resolveProxyImplementation } from "@robinhood-agent/chain/contract";
import { ChainQuarantineError } from "@robinhood-agent/chain/errors";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import { createLogger } from "@robinhood-agent/logging";
import type { UniswapDeploymentConfig } from "./swap/uniswap-amm.js";
import { TOKEN_LAUNCH_DEPLOYMENT } from "./token-launch/registry.js";

const log = createLogger({ component: "robinhood-chain-registry" });

export interface RegistryEntry {
  chainId: number;
  address: Address;
  protocol: string;
  contractName: string;
  source: string;
  sourceRetrievedAt: string;
  expectedProxyType?: "eip1967" | "transparent" | "minimal";
  expectedImplementation?: Address;
  observedCodeHash?: Hex;
  enabled: boolean;
  /** Set when a refresh detected a change and quarantined the entry. */
  quarantined?: boolean;
}

/** Research baseline date for the registry (§6). */
const RESEARCH_DATE = "2026-08-26T00:00:00.000Z";

function entry(
  chainId: number,
  address: string,
  protocol: string,
  contractName: string,
  extra: Partial<RegistryEntry> = {},
): RegistryEntry {
  return {
    chainId,
    address: getAddress(address),
    protocol,
    contractName,
    source: "robinhood-chain-docs",
    sourceRetrievedAt: RESEARCH_DATE,
    enabled: true,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// §6.1 Mainnet L1
// ---------------------------------------------------------------------------
const MAINNET_L1 = [
  entry(1, "0x23A19d23e89166adedbDcB432518AB01e4272D94", "arbitrum", "Rollup", {
    expectedProxyType: "transparent",
  }),
  entry(1, "0xBd0D173EEb87D57A09521c24388a12789F33ba96", "arbitrum", "SequencerInbox"),
  entry(1, "0x1232813BDd40aa9d53066A880dE78a4Be70B90FD", "arbitrum", "CoreProxyAdmin"),
  entry(1, "0x1A07cc4BD17E0118BdB54D70990D2158AbAD7a2D", "arbitrum", "DelayedInbox"),
  entry(1, "0xDf8755334ce7A73cCF6b581C02eA649AE3E864b3", "arbitrum", "Bridge"),
  entry(1, "0xf0ce991ea4A0d2400A4AB49b20ae333f6Dce3DE9", "arbitrum", "Outbox"),
  entry(1, "0x6a2E3a1e16FC29f27Ce61429746D558d656975bB", "arbitrum", "L1GatewayRouter", {
    expectedProxyType: "transparent",
  }),
  entry(1, "0x85001CC4867C5e1C22dA4B79BB8852B9e2a06da0", "arbitrum", "L1Erc20Gateway"),
  entry(1, "0x9368EAEbFe6E063C69dcF8126711A6997E0eCeE1", "arbitrum", "L1CustomGateway"),
  entry(1, "0xF7e12b9614b509C747ab4423bC4ACF923759Cf1B", "arbitrum", "L1WethGateway"),
  entry(1, "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "ethereum", "WETH"),
  // Robinhood's published parent-chain Multicall deployment.
  entry(1, "0x7cdCB0Cc61f47B8Dd8f47C5A29edaDd84a1BDf5e", "multicall", "Multicall"),
] as const;

// ---------------------------------------------------------------------------
// §6.2 Mainnet L2
// ---------------------------------------------------------------------------
const MAINNET_L2 = [
  entry(4663, "0x1E324B9316138CA9a73F960213621AD1aaf01B89", "arbitrum", "L2GatewayRouter", {
    expectedProxyType: "transparent",
  }),
  entry(4663, "0xfd9b17206278C16DdaacF6AC8f05dBf97EdCb31e", "arbitrum", "L2Erc20Gateway"),
  entry(4663, "0x912285144fC0f6e89d3Ed16F5Ab72f87A1878959", "arbitrum", "L2CustomGateway"),
  entry(4663, "0x1D187C3E2dA52D72BC9C41e3AbA0fdFa6a7bF055", "arbitrum", "L2WethGateway"),
  entry(4663, "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", "arbitrum", "WETH"),
  entry(4663, "0x2cAC2D899eCC914d704FeaAE33ac1bF36277DaD1", "multicall", "Multicall"),
  entry(4663, "0x000000000022D473030F116dDEE9F6B43aC78BA3", "permit2", "Permit2"),
  entry(4663, "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", "robinhood", "USDG"),
] as const;

// ---------------------------------------------------------------------------
// §6.3 Arbitrum Nitro precompiles (complete official list)
// ---------------------------------------------------------------------------
const PRECOMPILES = [
  entry(4663, "0x0000000000000000000000000000000000000064", "arbitrum", "ArbSys"),
  entry(4663, "0x0000000000000000000000000000000000000065", "arbitrum", "ArbInfo"),
  entry(4663, "0x0000000000000000000000000000000000000066", "arbitrum", "ArbAddressTable"),
  entry(4663, "0x0000000000000000000000000000000000000068", "arbitrum", "ArbFunctionTable"),
  entry(4663, "0x000000000000000000000000000000000000006b", "arbitrum", "ArbOwnerPublic"),
  entry(4663, "0x000000000000000000000000000000000000006c", "arbitrum", "ArbGasInfo"),
  entry(4663, "0x000000000000000000000000000000000000006d", "arbitrum", "ArbAggregator"),
  entry(4663, "0x000000000000000000000000000000000000006e", "arbitrum", "ArbRetryableTx"),
  entry(4663, "0x000000000000000000000000000000000000006f", "arbitrum", "ArbStatistics"),
  entry(4663, "0x0000000000000000000000000000000000000070", "arbitrum", "ArbOwner"),
  entry(4663, "0x0000000000000000000000000000000000000071", "arbitrum", "ArbWasm"),
  entry(4663, "0x0000000000000000000000000000000000000072", "arbitrum", "ArbWasmCache"),
  entry(4663, "0x00000000000000000000000000000000000000c8", "arbitrum", "NodeInterface"),
] as const;

// ---------------------------------------------------------------------------
// Uniswap deployments explicitly published for Robinhood Chain. The v2/v3/v4
// factories, routers and PoolManager come from Uniswap's official Robinhood
// Chain deployment list (Universal Router is 2.1.1 there; no 2.0 deployment
// exists on chain 4663). These enable direct AMM quoting/execution (§21.3);
// provider quote responses remain authoritative for swap transaction
// destinations.
// ---------------------------------------------------------------------------
const UNISWAP = [
  entry(4663, "0x000000000022D473030F116dDEE9F6B43aC78BA3", "uniswap", "Permit2"),
  entry(4663, "0x000000007A1C8e570011EeDF86A2A35593013cBA", "uniswap", "DutchReactor"),
  entry(4663, "0x00000000a3db63Df9078cBF3dF88B4CAdD5a7F58", "uniswap", "OrderQuoter"),
  entry(4663, "0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f", "uniswap", "UniswapV2Factory"),
  entry(4663, "0x89e5db8b5aa49aa85ac63f691524311aeb649eba", "uniswap", "UniswapV2Router"),
  entry(4663, "0x1f7d7550b1b028f7571e69a784071f0205fd2efa", "uniswap", "UniswapV3Factory"),
  entry(4663, "0xcaf681a66d020601342297493863e78c959e5cb2", "uniswap", "UniswapV3SwapRouter"),
  entry(4663, "0x8366a39cc670b4001a1121b8f6a443a643e40951", "uniswap", "V4PoolManager"),
  entry(4663, "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b", "uniswap", "V4StateView", { source: "https://developers.uniswap.org/docs/protocols/v4/deployments", sourceRetrievedAt: "2026-09-05T00:00:00.000Z" }),
  entry(4663, "0x58daec3116aae6D93017bAAea7749052E8a04fA7", "uniswap", "V4PositionManager", {
    observedCodeHash: TOKEN_LAUNCH_DEPLOYMENT.components["positionManager"]!.codeHash,
  }),
  entry(4663, "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94", "uniswap", "V4Quoter", {
    observedCodeHash: TOKEN_LAUNCH_DEPLOYMENT.components["quoter"]!.codeHash,
  }),
  entry(4663, "0x8876789976decbfcbbbe364623c63652db8c0904", "uniswap", "UniversalRouter"),
] as const;

const TOKEN_LAUNCH = Object.entries(TOKEN_LAUNCH_DEPLOYMENT.components).map(([name, component]) =>
  entry(TOKEN_LAUNCH_DEPLOYMENT.chainId, component.address, "uniswap-instant-launch", name, {
    source: "uniswap-liquidity-launcher-reviewed-deployment",
    sourceRetrievedAt: TOKEN_LAUNCH_DEPLOYMENT.sdk.reviewedAt,
    observedCodeHash: component.codeHash,
  }),
);

export const OFFICIAL_CONTRACT_REGISTRY: readonly RegistryEntry[] = Object.freeze([
  ...MAINNET_L1,
  ...MAINNET_L2,
  ...PRECOMPILES,
  ...UNISWAP,
  ...TOKEN_LAUNCH,
]);

const registryByChain = new Map<number, RegistryEntry[]>();
const quarantinedProtocols = new Set<string>();

export function entriesForChain(chainId: number): RegistryEntry[] {
  let rows = registryByChain.get(chainId);
  if (!rows) {
    rows = OFFICIAL_CONTRACT_REGISTRY.filter((item) => item.chainId === chainId);
    registryByChain.set(chainId, rows);
  }
  return rows;
}

export function findRegistryEntry(chainId: number, address: Address): RegistryEntry | undefined {
  return entriesForChain(chainId).find((item) => item.address.toLowerCase() === address.toLowerCase());
}

export function registryEntryForProtocol(chainId: number, protocol: string): RegistryEntry | undefined {
  return entriesForChain(chainId).find((item) => item.protocol === protocol);
}

/**
 * Resolve a Uniswap deployment config from registered, verified
 * protocol-"uniswap" entries (§21.3, §42). Contract names follow the official
 * deployment naming. Any address that is not yet registered stays undefined so
 * direct AMM execution fails closed ("direct deployment sync pending") instead
 * of fabricating an address. With no entries at all the returned config has
 * every address undefined and `source`/`verifiedAt` reflect the registry
 * baseline.
 */
export function resolveUniswapDeploymentsFromRegistry(chainId: number): UniswapDeploymentConfig {
  const byContractName = new Map(
    entriesForChain(chainId)
      .filter((item) => item.protocol === "uniswap")
      .map((row) => [row.contractName, row.address] as const),
  );
  const v2Factory = byContractName.get("UniswapV2Factory");
  const v2Router = byContractName.get("UniswapV2Router");
  const v3Factory = byContractName.get("UniswapV3Factory");
  const v3SwapRouter = byContractName.get("UniswapV3SwapRouter");
  const v3NonfungiblePositionManager = byContractName.get("NonfungiblePositionManager");
  const v4PoolManager = byContractName.get("V4PoolManager");
  const v4PositionManager = byContractName.get("V4PositionManager");
  const universalRouter = byContractName.get("UniversalRouter");
  const permit2 = byContractName.get("Permit2");
  const dutchReactor = byContractName.get("DutchReactor");
  return {
    chainId,
    ...(v2Factory ? { v2Factory } : {}),
    ...(v2Router ? { v2Router } : {}),
    ...(v3Factory ? { v3Factory } : {}),
    ...(v3SwapRouter ? { v3SwapRouter } : {}),
    ...(v3NonfungiblePositionManager ? { v3NonfungiblePositionManager } : {}),
    ...(v4PoolManager ? { v4PoolManager } : {}),
    ...(v4PositionManager ? { v4PositionManager } : {}),
    ...(universalRouter ? { universalRouter } : {}),
    ...(permit2 ? { permit2 } : {}),
    ...(dutchReactor ? { dutchReactor } : {}),
    source: "robinhood-chain-registry",
    verifiedAt: RESEARCH_DATE,
  };
}

function codeHash(code: Hex): Hex {
  return keccak256(code);
}

/**
 * Verify registry entries against live chain state (§6). Every entry must
 * have non-empty bytecode; expected proxies are resolved and compared. A
 * mismatch quarantines the protocol so mutation adapters fail closed.
 *
 * Precompile entries (address <= 0xff) are structural and skipped.
 */
export async function verifyContractRegistry(
  network: ChainNetwork,
  entries: readonly RegistryEntry[] = OFFICIAL_CONTRACT_REGISTRY,
): Promise<{
  verified: RegistryEntry[];
  quarantined: RegistryEntry[];
}> {
  const verified: RegistryEntry[] = [];
  const quarantined: RegistryEntry[] = [];
  // Entries are verified against live chain state; reads for each entry are
  // independent, so process them with bounded concurrency. Each entry's
  // bytecode is fetched exactly once (previously the identical eth_getCode
  // fired twice per entry — once for the presence check and again for the
  // code hash).
  const chainEntries = entries.filter((item) => item.chainId === network.id);
  const processEntry = async (item: RegistryEntry): Promise<void> => {
    const isPrecompile = BigInt(item.address) < 0x100n;
    if (isPrecompile) {
      verified.push(item);
      return;
    }
    try {
      const bytecode = (await readContractBytecode(network, item.address)) ?? "0x";
      if (!bytecode || bytecode === "0x") {
        const changed = { ...item, enabled: false, quarantined: true };
        quarantined.push(changed);
        quarantineProtocol(item.protocol, `no bytecode at ${item.address}`);
        return;
      }
      let observedImplementation: Address | undefined;
      if (item.expectedProxyType && item.expectedProxyType !== "minimal") {
        observedImplementation = (await resolveProxyImplementation(network, item.address)) ?? undefined;
        if (item.expectedImplementation && observedImplementation !== item.expectedImplementation) {
          const changed = { ...item, enabled: false, quarantined: true };
          quarantined.push(changed);
          quarantineProtocol(item.protocol, `implementation changed for ${item.address}`);
          return;
        }
      }
      verified.push({ ...item, observedCodeHash: codeHash(bytecode) });
    } catch (error) {
      log.warn({ err: error, protocol: item.protocol, address: item.address }, "registry verification failed");
      const changed = { ...item, enabled: false, quarantined: true };
      quarantined.push(changed);
      quarantineProtocol(item.protocol, `verification error for ${item.address}`);
    }
  };
  const CONCURRENCY = 8;
  for (let offset = 0; offset < chainEntries.length; offset += CONCURRENCY) {
    await Promise.all(chainEntries.slice(offset, offset + CONCURRENCY).map(processEntry));
  }
  return { verified, quarantined };
}

export function quarantineProtocol(protocol: string, reason: string): void {
  quarantinedProtocols.add(protocol);
  log.warn({ protocol, reason }, "protocol mutation adapter quarantined");
}

export function isProtocolQuarantined(protocol: string): boolean {
  return quarantinedProtocols.has(protocol);
}

/** Mutation adapters fail closed when their required deployment is quarantined. */
export function assertProtocolEnabled(protocol: string): void {
  if (isProtocolQuarantined(protocol)) {
    throw new ChainQuarantineError(`${protocol} is quarantined pending deployment verification`, protocol);
  }
}

export { ChainQuarantineError };
