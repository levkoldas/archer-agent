import {
  createPublicClient,
  getAddress,
  http,
  keccak256,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import {
  TOKEN_LAUNCH_DEPLOYMENT,
  tokenLaunchComponent,
  tokenLaunchExpectedFeeSplits,
} from "../src/token-launch/registry.js";
import { attestCompatibleInstantLaunchStrategy } from "../src/token-launch/flexible-strategy.js";

import { TOKEN_LAUNCH_CHAIN_ID as CHAIN_ID, TOKEN_LAUNCH_SDK_VERSION } from "../src/token-launch/constants.js";
import { assertPinnedTokenLaunchSdk, tokenLaunchSdk } from "../src/token-launch/sdk.js";

const sdk = tokenLaunchSdk();
const DEFAULT_RPC = "https://rpc.mainnet.chain.robinhood.com";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

const strategyAbi = parseAbi([
  "function launcher() view returns (address)",
  "function feeSplitter() view returns (address)",
  "function beneficiaryVault() view returns (address)",
  "function poolManager() view returns (address)",
  "function positionManager() view returns (address)",
  "function TOTAL_SUPPLY() view returns (uint256)",
  "function LP_FEE() view returns (uint24)",
  "function TICK_SPACING() view returns (int24)",
  "function MIN_LAUNCH_TICK() view returns (int24)",
  "function initialTick() view returns (int24)",
]);

const feeSplitterAbi = parseAbi([
  "function positionManager() view returns (address)",
  "function getSplits() view returns ((address recipient,uint16 nativeBps,uint16 tokenBps,bool useCallback)[])",
]);

const rpcUrl = process.env["ROBINHOOD_CHAIN_RPC_URL"] ?? DEFAULT_RPC;
const archiveRpcUrl = process.env["ROBINHOOD_CHAIN_ARCHIVE_RPC_URL"];
const chain = {
  id: CHAIN_ID,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
} as const;
const client = createPublicClient({
  chain,
  transport: http(rpcUrl, { retryCount: 2, timeout: 15_000 }),
});
const archiveClient = archiveRpcUrl
  ? createPublicClient({
      chain: { ...chain, rpcUrls: { default: { http: [archiveRpcUrl] } } },
      transport: http(archiveRpcUrl, { retryCount: 2, timeout: 30_000 }),
    })
  : undefined;

assertPinnedTokenLaunchSdk();
const launcher = sdk.getLauncherAddresses(CHAIN_ID);
const creatorFeesOff = sdk.getInstantLaunchDeployment(TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.strategy);
const creatorFeesOn = sdk.getInstantLaunchDeployment(TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.strategy);
if (!launcher?.uerc20Factory || !launcher.positionManager || !creatorFeesOff || !creatorFeesOn) {
  throw new Error("The pinned SDK does not contain a complete Robinhood Instant Launch deployment");
}

const chainId = await client.getChainId();
if (chainId !== CHAIN_ID) throw new Error(`RPC chain mismatch: expected ${CHAIN_ID}, received ${chainId}`);
const [latestBlock, finalizedBlock] = await Promise.all([
  client.getBlock(),
  client.getBlock({ blockTag: "finalized" }).catch(() => undefined),
]);

async function canReadAttestationStateAt(blockNumber: bigint): Promise<boolean> {
  try {
    const [launcherCode, observedLauncher] = await Promise.all([
      client.getCode({ address: launcher.liquidityLauncher, blockNumber }),
      client.readContract({
        address: creatorFeesOff.strategy,
        abi: strategyAbi,
        functionName: "launcher",
        blockNumber,
      }),
    ]);
    return Boolean(
      launcherCode &&
        launcherCode !== "0x" &&
        getAddress(observedLauncher) === getAddress(launcher.liquidityLauncher),
    );
  } catch {
    return false;
  }
}

// Robinhood's public RPC can expose a finalized header after pruning the state
// required by eth_call/getCode at that block. Prefer finalized state when it is
// actually readable; otherwise attest one explicit latest block and retain the
// finalized header separately in the generated evidence.
const usesFinalizedState = finalizedBlock
  ? await canReadAttestationStateAt(finalizedBlock.number)
  : false;
const block = finalizedBlock && usesFinalizedState ? finalizedBlock : latestBlock;

async function readStrategy(strategy: Address) {
  const [launcherAddress, feeSplitter, beneficiaryVault, poolManager, positionManager, totalSupplyRaw, lpFee, tickSpacing, minLaunchTick, initialTick] =
    await Promise.all([
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "launcher", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "feeSplitter", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "beneficiaryVault", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "poolManager", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "positionManager", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "TOTAL_SUPPLY", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "LP_FEE", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "TICK_SPACING", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "MIN_LAUNCH_TICK", blockNumber: block.number }),
      client.readContract({ address: strategy, abi: strategyAbi, functionName: "initialTick", blockNumber: block.number }),
    ]);
  return {
    launcher: getAddress(launcherAddress),
    feeSplitter: getAddress(feeSplitter),
    beneficiaryVault: getAddress(beneficiaryVault),
    poolManager: getAddress(poolManager),
    positionManager: getAddress(positionManager),
    totalSupplyRaw,
    lpFee,
    tickSpacing,
    minLaunchTick,
    initialTick,
  };
}

async function readFeeSplitter(feeSplitter: Address) {
  const [positionManager, splits] = await Promise.all([
    client.readContract({
      address: feeSplitter,
      abi: feeSplitterAbi,
      functionName: "positionManager",
      blockNumber: block.number,
    }),
    client.readContract({
      address: feeSplitter,
      abi: feeSplitterAbi,
      functionName: "getSplits",
      blockNumber: block.number,
    }),
  ]);
  return {
    positionManager: getAddress(positionManager),
    splits: splits.map((split) => ({ ...split, recipient: getAddress(split.recipient) })),
  };
}

const [offGetters, onGetters, offSplitter, onSplitter] = await Promise.all([
  readStrategy(creatorFeesOff.strategy),
  readStrategy(creatorFeesOn.strategy),
  readFeeSplitter(creatorFeesOff.feeSplitter),
  readFeeSplitter(creatorFeesOn.feeSplitter),
]);

if (offGetters.beneficiaryVault !== ZERO_ADDRESS) throw new Error("Fees-off strategy beneficiary vault is nonzero");
if (onGetters.beneficiaryVault === ZERO_ADDRESS) throw new Error("Fees-on strategy beneficiary vault is zero");
if (offGetters.poolManager !== onGetters.poolManager) throw new Error("Strategy pool managers disagree");
if (offGetters.positionManager !== onGetters.positionManager) throw new Error("Strategy position managers disagree");

const components = {
  launcher: launcher.liquidityLauncher,
  uerc20Factory: launcher.uerc20Factory,
  permit2: launcher.permit2,
  poolManager: offGetters.poolManager,
  positionManager: launcher.positionManager,
  quoter: tokenLaunchComponent("quoter").address,
  creatorFeesOffStrategy: creatorFeesOff.strategy,
  creatorFeesOffFeeSplitter: creatorFeesOff.feeSplitter,
  creatorFeesOnStrategy: creatorFeesOn.strategy,
  creatorFeesOnFeeSplitter: creatorFeesOn.feeSplitter,
  beneficiaryVault: onGetters.beneficiaryVault,
  compoundingClaimRecipient: tokenLaunchComponent("compoundingClaimRecipient").address,
} satisfies Record<string, Address>;

const codeEntries = await Promise.all(
  Object.entries(components).map(async ([name, address]) => {
    const code = await client.getCode({ address, blockNumber: block.number });
    if (!code || code === "0x") {
      throw new Error(`${name} has no runtime bytecode at attestation block ${block.number}`);
    }
    return [name, { address, codeHash: keccak256(code as Hex) }] as const;
  }),
);

async function discoverDeploymentBlock(address: Address): Promise<bigint> {
  if (!archiveClient) {
    throw new Error("--discover-deployment-blocks requires ROBINHOOD_CHAIN_ARCHIVE_RPC_URL");
  }
  let low = 0n;
  let high = block.number;
  while (low < high) {
    const middle = (low + high) / 2n;
    const code = await archiveClient.getCode({ address, blockNumber: middle });
    if (code && code !== "0x") high = middle;
    else low = middle + 1n;
  }
  const code = await archiveClient.getCode({ address, blockNumber: low });
  if (!code || code === "0x") throw new Error(`No deployment block found for ${address}`);
  return low;
}

const deploymentBlocks: Record<string, string> = { ...TOKEN_LAUNCH_DEPLOYMENT.deploymentBlocks };
if (process.argv.includes("--discover-deployment-blocks")) {
  for (const [name, address] of Object.entries(components)) {
    deploymentBlocks[name] = (await discoverDeploymentBlock(address)).toString();
  }
}

const result = {
  schemaVersion: 1,
  sdkPackage: "@uniswap/liquidity-launcher-sdk",
  sdkVersion: TOKEN_LAUNCH_SDK_VERSION,
  sdkCommit: "74827a8ad193277ffe42a31635fd77a53f48ae71",
  sdkIntegrity: "sha512-hzbJNqkSFjvr10uanmhxcU5KIN1BSaU2/ND7B2Q4TCdXV5sEDXPOUnSujF85xHP+r6op+qA/j69RoyxpnTVzvg==",
  launcherCommit: TOKEN_LAUNCH_DEPLOYMENT.launcherCommit,
  chainId,
  blockNumber: block.number,
  blockHash: block.hash,
  finalizedBlockNumber: finalizedBlock?.number,
  finalizedBlockHash: finalizedBlock?.hash,
  stateReadSource: usesFinalizedState ? "finalized" : "latest",
  generatedAt: new Date().toISOString(),
  deploymentBlocks,
  deploymentTransactions: TOKEN_LAUNCH_DEPLOYMENT.deploymentTransactions,
  components: Object.fromEntries(
    codeEntries.sort(([, left], [, right]) => left.address.toLowerCase().localeCompare(right.address.toLowerCase())),
  ),
  variants: {
    creatorFeesOff: { ...creatorFeesOff, getters: offGetters, splitter: offSplitter },
    creatorFeesOn: { ...creatorFeesOn, getters: onGetters, splitter: onSplitter },
  },
};

function comparable(value: unknown): string {
  return JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item));
}

function assertSame(label: string, actual: unknown, expected: unknown): void {
  if (comparable(actual).toLowerCase() !== comparable(expected).toLowerCase()) {
    throw new Error(`${label} drifted from the reviewed registry`);
  }
}

function normalizedSplits(splits: readonly {
  recipient: Address;
  nativeBps: number | bigint;
  tokenBps: number | bigint;
  useCallback: boolean;
}[]) {
  return splits
    .map((split) => ({
      recipient: getAddress(split.recipient),
      nativeBps: BigInt(split.nativeBps),
      tokenBps: BigInt(split.tokenBps),
      useCallback: split.useCallback,
    }))
    .sort((left, right) => left.recipient.toLowerCase().localeCompare(right.recipient.toLowerCase()));
}

if (process.argv.includes("--verify")) {
  const [flexibleOff, flexibleOn] = await Promise.all([
    attestCompatibleInstantLaunchStrategy(client, creatorFeesOff.strategy, { blockNumber: block.number }),
    attestCompatibleInstantLaunchStrategy(client, creatorFeesOn.strategy, { blockNumber: block.number }),
  ]);
  assertSame("flexible fees-off strategy", flexibleOff.strategy, creatorFeesOff.strategy);
  assertSame("flexible fees-on strategy", flexibleOn.strategy, creatorFeesOn.strategy);
  const observedComponents = Object.fromEntries(codeEntries);
  for (const [name, expected] of Object.entries(TOKEN_LAUNCH_DEPLOYMENT.components)) {
    const observed = observedComponents[name];
    if (!observed) throw new Error(`Reviewed component ${name} was not included in the snapshot`);
    assertSame(`${name} address`, observed.address, expected.address);
    assertSame(`${name} code hash`, observed.codeHash, expected.codeHash);
    const deployedAt = TOKEN_LAUNCH_DEPLOYMENT.deploymentBlocks[name];
    if (!deployedAt) throw new Error(`Reviewed component ${name} has no deployment block`);
    const deploymentBlock = BigInt(deployedAt);
    const deploymentTransaction = TOKEN_LAUNCH_DEPLOYMENT.deploymentTransactions[name];
    if (deploymentTransaction) {
      const receipt = await client.getTransactionReceipt({ hash: deploymentTransaction });
      if (receipt.status !== "success" || receipt.blockNumber !== deploymentBlock) {
        throw new Error(`${name} deployment transaction metadata is incorrect`);
      }
    } else if (deploymentBlock !== 0n) {
      throw new Error(`${name} has neither a deployment transaction nor a genesis deployment block`);
    }
    if (archiveClient) {
      const [atDeployment, beforeDeployment] = await Promise.all([
        archiveClient.getCode({ address: expected.address, blockNumber: deploymentBlock }),
        deploymentBlock === 0n
          ? Promise.resolve<Hex>("0x")
          : archiveClient.getCode({ address: expected.address, blockNumber: deploymentBlock - 1n }),
      ]);
      if (!atDeployment || atDeployment === "0x" || beforeDeployment !== "0x") {
        throw new Error(`${name} deployment block metadata is incorrect`);
      }
    }
  }
  assertSame("SDK launcher", launcher.liquidityLauncher, TOKEN_LAUNCH_DEPLOYMENT.components["launcher"]!.address);
  assertSame("SDK factory", launcher.uerc20Factory, TOKEN_LAUNCH_DEPLOYMENT.components["uerc20Factory"]!.address);
  assertSame("SDK Permit2", launcher.permit2, TOKEN_LAUNCH_DEPLOYMENT.components["permit2"]!.address);
  assertSame("SDK position manager", launcher.positionManager, TOKEN_LAUNCH_DEPLOYMENT.components["positionManager"]!.address);
  assertSame("fees-off strategy", creatorFeesOff.strategy, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.strategy);
  assertSame("fees-off splitter", creatorFeesOff.feeSplitter, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.feeSplitter);
  assertSame("fees-on strategy", creatorFeesOn.strategy, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.strategy);
  assertSame("fees-on splitter", creatorFeesOn.feeSplitter, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.feeSplitter);
  assertSame("fees-off splitter position manager", offSplitter.positionManager, TOKEN_LAUNCH_DEPLOYMENT.components["positionManager"]!.address);
  assertSame("fees-on splitter position manager", onSplitter.positionManager, TOKEN_LAUNCH_DEPLOYMENT.components["positionManager"]!.address);
  assertSame("fees-off splitter allocations", normalizedSplits(offSplitter.splits), normalizedSplits(tokenLaunchExpectedFeeSplits(false)));
  assertSame("fees-on splitter allocations", normalizedSplits(onSplitter.splits), normalizedSplits(tokenLaunchExpectedFeeSplits(true)));
  for (const [label, getters, variant] of [
    ["fees-off", offGetters, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff],
    ["fees-on", onGetters, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn],
  ] as const) {
    assertSame(`${label} launcher getter`, getters.launcher, TOKEN_LAUNCH_DEPLOYMENT.components["launcher"]!.address);
    assertSame(`${label} splitter getter`, getters.feeSplitter, variant.feeSplitter);
    assertSame(`${label} beneficiary getter`, getters.beneficiaryVault, variant.beneficiaryVault);
    assertSame(`${label} pool manager getter`, getters.poolManager, TOKEN_LAUNCH_DEPLOYMENT.components["poolManager"]!.address);
    assertSame(`${label} position manager getter`, getters.positionManager, TOKEN_LAUNCH_DEPLOYMENT.components["positionManager"]!.address);
    assertSame(`${label} total supply`, getters.totalSupplyRaw, TOKEN_LAUNCH_DEPLOYMENT.constants.totalSupplyRaw);
    assertSame(`${label} LP fee`, getters.lpFee, TOKEN_LAUNCH_DEPLOYMENT.constants.lpFee);
    assertSame(`${label} tick spacing`, getters.tickSpacing, TOKEN_LAUNCH_DEPLOYMENT.constants.tickSpacing);
    assertSame(`${label} minimum tick`, getters.minLaunchTick, TOKEN_LAUNCH_DEPLOYMENT.constants.minLaunchTick);
    assertSame(`${label} initial tick`, getters.initialTick, TOKEN_LAUNCH_DEPLOYMENT.constants.initialTick);
  }
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
      chainId,
      checkedBlockNumber: block.number.toString(),
      checkedBlockHash: block.hash,
      stateReadSource: usesFinalizedState ? "finalized" : "latest",
      finalizedHeaderNumber: finalizedBlock?.number.toString(),
      finalizedHeaderHash: finalizedBlock?.hash,
      historicalDeploymentVerification: archiveClient ? "verified" : "not_run_archive_rpc_not_configured",
    })}\n`,
  );
} else {
  process.stdout.write(`${JSON.stringify(result, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2)}\n`);
}
