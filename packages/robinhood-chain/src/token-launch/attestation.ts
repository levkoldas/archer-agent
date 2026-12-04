import { getAddress, isAddressEqual, keccak256, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { TOKEN_LAUNCH_TOTAL_SUPPLY_RAW } from "./constants.js";
import { TOKEN_LAUNCH_DEPLOYMENT, tokenLaunchExpectedFeeSplits } from "./registry.js";
import { assertPinnedTokenLaunchSdk } from "./sdk.js";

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

export type TokenLaunchAttestation = {
  ok: true;
  checkedAt: string;
  blockNumber: bigint;
  blockHash: Hex;
  cacheAnchorHash: Hex;
};

async function readStrategy(client: PublicClient, address: Address, blockNumber: bigint) {
  const read = <TName extends "launcher" | "feeSplitter" | "beneficiaryVault" | "poolManager" | "positionManager" | "TOTAL_SUPPLY" | "LP_FEE" | "TICK_SPACING" | "MIN_LAUNCH_TICK" | "initialTick">(
    functionName: TName,
  ) => client.readContract({ address, abi: strategyAbi, functionName, blockNumber });
  const [launcher, feeSplitter, beneficiaryVault, poolManager, positionManager, totalSupply, lpFee, tickSpacing, minLaunchTick, initialTick] = await Promise.all([
    read("launcher"), read("feeSplitter"), read("beneficiaryVault"), read("poolManager"), read("positionManager"),
    read("TOTAL_SUPPLY"), read("LP_FEE"), read("TICK_SPACING"), read("MIN_LAUNCH_TICK"), read("initialTick"),
  ]);
  return { launcher, feeSplitter, beneficiaryVault, poolManager, positionManager, totalSupply, lpFee, tickSpacing, minLaunchTick, initialTick };
}

async function readFeeSplitter(client: PublicClient, address: Address, blockNumber: bigint) {
  const [positionManager, splits] = await Promise.all([
    client.readContract({ address, abi: feeSplitterAbi, functionName: "positionManager", blockNumber }),
    client.readContract({ address, abi: feeSplitterAbi, functionName: "getSplits", blockNumber }),
  ]);
  return { positionManager, splits };
}

function feeSplitKey(split: {
  recipient: Address;
  nativeBps: number | bigint;
  tokenBps: number | bigint;
  useCallback: boolean;
}): string {
  return [
    getAddress(split.recipient).toLowerCase(),
    BigInt(split.nativeBps).toString(),
    BigInt(split.tokenBps).toString(),
    split.useCallback ? "callback" : "no-callback",
  ].join(":");
}

function assertFeeSplitterValues(
  actual: Awaited<ReturnType<typeof readFeeSplitter>>,
  feesEnabled: boolean,
): void {
  if (!isAddressEqual(actual.positionManager, TOKEN_LAUNCH_DEPLOYMENT.components["positionManager"]!.address)) {
    throw new Error("Fee splitter position manager getter mismatch");
  }
  const observed = actual.splits.map(feeSplitKey).sort();
  const expected = tokenLaunchExpectedFeeSplits(feesEnabled).map(feeSplitKey).sort();
  if (observed.length !== expected.length || observed.some((split, index) => split !== expected[index])) {
    throw new Error(
      `${feesEnabled ? "Creator-fees-on" : "Creator-fees-off"} splitter allocation mismatch`,
    );
  }
}

function assertStrategyValues(actual: Awaited<ReturnType<typeof readStrategy>>, feesEnabled: boolean): void {
  const expected = TOKEN_LAUNCH_DEPLOYMENT;
  const variant = feesEnabled ? expected.variants.creatorFeesOn : expected.variants.creatorFeesOff;
  if (!isAddressEqual(actual.launcher, expected.components["launcher"]!.address)) throw new Error("Strategy launcher getter mismatch");
  if (!isAddressEqual(actual.feeSplitter, variant.feeSplitter)) throw new Error("Strategy fee splitter getter mismatch");
  if (!isAddressEqual(actual.beneficiaryVault, variant.beneficiaryVault)) throw new Error("Strategy beneficiary vault getter mismatch");
  if (!isAddressEqual(actual.poolManager, expected.components["poolManager"]!.address)) throw new Error("Strategy pool manager getter mismatch");
  if (!isAddressEqual(actual.positionManager, expected.components["positionManager"]!.address)) throw new Error("Strategy position manager getter mismatch");
  if (actual.totalSupply !== TOKEN_LAUNCH_TOTAL_SUPPLY_RAW || actual.lpFee !== expected.constants.lpFee || actual.tickSpacing !== expected.constants.tickSpacing || actual.minLaunchTick !== expected.constants.minLaunchTick || actual.initialTick !== expected.constants.initialTick) {
    throw new Error("Strategy economic constants do not match the pinned launch profile");
  }
}

export async function attestTokenLaunchDeployment(client: PublicClient, options: { force?: boolean; cacheMs?: number } = {}): Promise<TokenLaunchAttestation> {
  void options; // All callers, including force, receive a current attestation.
  assertPinnedTokenLaunchSdk();
  const chainId = await client.getChainId();
  if (chainId !== TOKEN_LAUNCH_DEPLOYMENT.chainId) throw new Error(`Token launch RPC chain mismatch: ${chainId}`);
  const block = await client.getBlock();
  if (!block.hash) throw new Error("RPC did not return a latest block hash");
  const componentEntries = Object.entries(TOKEN_LAUNCH_DEPLOYMENT.components);
  await Promise.all(componentEntries.map(async ([name, component]) => {
    const code = await client.getCode({ address: component.address, blockNumber: block.number });
    if (!code || code === "0x") throw new Error(`Attested token launch component ${name} has no bytecode`);
    if (keccak256(code) !== component.codeHash) throw new Error(`Attested token launch component ${name} bytecode changed`);
  }));
  const [off, on, offSplitter, onSplitter] = await Promise.all([
    readStrategy(client, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.strategy, block.number),
    readStrategy(client, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.strategy, block.number),
    readFeeSplitter(client, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.feeSplitter, block.number),
    readFeeSplitter(client, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.feeSplitter, block.number),
  ]);
  assertStrategyValues(off, false);
  assertStrategyValues(on, true);
  assertFeeSplitterValues(offSplitter, false);
  assertFeeSplitterValues(onSplitter, true);
  const result: TokenLaunchAttestation = {
    ok: true,
    checkedAt: new Date().toISOString(),
    blockNumber: block.number,
    blockHash: block.hash,
    cacheAnchorHash: block.hash,
  };
  // Height-anchored reads remain request-local; never advertise hash-pinned reuse.
  const finalBlock = await client.getBlock({ blockNumber: block.number });
  if (finalBlock.hash !== block.hash) throw new Error("Token launch attestation block changed during reads");
  return result;
}

export function clearTokenLaunchAttestationCache(): void {
  // Attestations are phase-local; there is no process safety-verdict cache.
}

export function tokenLaunchAttestedAddress(value: string): Address {
  return getAddress(value);
}
