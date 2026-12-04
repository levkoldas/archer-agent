import {
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { z } from "zod";
import {
  FEE_SPLITTER_IMMUTABLE_REFERENCES,
  FEE_SPLITTER_RUNTIME_TEMPLATE,
  INSTANT_LAUNCH_STRATEGY_IMMUTABLE_REFERENCES,
  INSTANT_LAUNCH_STRATEGY_RUNTIME_TEMPLATE,
  TOKEN_LAUNCH_CONTRACT_SOURCE_COMMIT,
} from "./artifacts.generated.js";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_DECIMALS,
  TOKEN_LAUNCH_HOOKS,
  TOKEN_LAUNCH_NATIVE_CURRENCY,
} from "./constants.js";
import { TOKEN_LAUNCH_DEPLOYMENT } from "./registry.js";
import { tokenLaunchFeeSplitSchema } from "./schemas.js";

const ZERO_ADDRESS = TOKEN_LAUNCH_NATIVE_CURRENCY;

export const instantLaunchStrategyReadAbi = parseAbi([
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

export const feeSplitterReadAbi = parseAbi([
  "function positionManager() view returns (address)",
  "function getSplits() view returns ((address recipient,uint16 nativeBps,uint16 tokenBps,bool useCallback)[])",
]);

export const beneficiaryVaultReadAbi = parseAbi([
  "function positionManager() view returns (address)",
]);

const addressSchema = z.string().transform((value) => getAddress(value));
const hexSchema = z.custom<Hex>((value) => typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value));

export const tokenLaunchStrategySnapshotSchema = z
  .object({
    schemaVersion: z.literal(1),
    sourceCommit: z.literal(TOKEN_LAUNCH_CONTRACT_SOURCE_COMMIT),
    source: z.enum(["canonical", "user_deployed"]),
    chainId: z.literal(TOKEN_LAUNCH_CHAIN_ID),
    strategy: addressSchema,
    strategyCodeHash: hexSchema,
    feeSplitter: addressSchema,
    feeSplitterCodeHash: hexSchema,
    beneficiaryVault: addressSchema,
    launcher: addressSchema,
    poolManager: addressSchema,
    positionManager: addressSchema,
    totalSupplyRaw: z.string().regex(/^[1-9]\d*$/),
    decimals: z.literal(TOKEN_LAUNCH_DECIMALS),
    lpFee: z.number().int().min(0).max(0xff_ffff),
    tickSpacing: z.number().int().min(-0x80_0000).max(0x7f_ffff).refine((value) => value !== 0),
    minLaunchTick: z.number().int().min(-0x80_0000).max(0x7f_ffff),
    initialTick: z.number().int().min(-0x80_0000).max(0x7f_ffff),
    hooks: z.literal(TOKEN_LAUNCH_HOOKS),
    quoteCurrency: z.literal(TOKEN_LAUNCH_NATIVE_CURRENCY),
    beneficiaryVaultEnabled: z.boolean(),
    beneficiaryNftStandard: z.boolean(),
    beneficiaryNativeBps: z.number().int().min(0).max(10_000),
    beneficiaryTokenBps: z.number().int().min(0).max(10_000),
    feeSplits: z.array(tokenLaunchFeeSplitSchema).min(1),
    attestedBlockNumber: z.string().regex(/^\d+$/),
    attestedBlockHash: hexSchema,
  })
  .strict();

export type TokenLaunchStrategySnapshot = z.infer<typeof tokenLaunchStrategySnapshotSchema>;

export const tokenLaunchFeeSplitterSnapshotSchema = z.object({
  address: addressSchema,
  codeHash: hexSchema,
  positionManager: addressSchema,
  feeSplits: z.array(tokenLaunchFeeSplitSchema).min(1),
}).strict();

export type TokenLaunchFeeSplitterSnapshot = z.infer<typeof tokenLaunchFeeSplitterSnapshotSchema>;

type ImmutableReferences = Record<string, readonly { start: number; length: number }[]>;

function maskImmutableReferences(code: Hex, references: ImmutableReferences): string {
  const characters = code.slice(2).toLowerCase().split("");
  for (const entries of Object.values(references)) {
    for (const entry of entries) {
      const start = entry.start * 2;
      const end = start + entry.length * 2;
      if (end > characters.length) return "invalid";
      characters.fill("0", start, end);
    }
  }
  return characters.join("");
}

export function matchesTokenLaunchRuntimeTemplate(
  code: Hex,
  template: Hex,
  references: ImmutableReferences,
): boolean {
  return code.length === template.length && maskImmutableReferences(code, references) === maskImmutableReferences(template, references);
}

function canonicalStrategyAddress(address: Address): boolean {
  return [
    TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.strategy,
    TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.strategy,
  ].some((candidate) => isAddressEqual(candidate, address));
}

function validateFeeSplits(
  raw: readonly { recipient: Address; nativeBps: number; tokenBps: number; useCallback: boolean }[],
) {
  const feeSplits = raw.map((split) => tokenLaunchFeeSplitSchema.parse({
    recipient: split.recipient,
    nativeBps: Number(split.nativeBps),
    tokenBps: Number(split.tokenBps),
    useCallback: split.useCallback,
  }));
  const recipients = feeSplits.map((split) => split.recipient.toLowerCase());
  if (new Set(recipients).size !== recipients.length) throw new Error("FeeSplitter contains duplicate recipients");
  if (feeSplits.reduce((sum, split) => sum + split.nativeBps, 0) !== 10_000) {
    throw new Error("FeeSplitter native shares do not total 10,000 bps");
  }
  if (feeSplits.reduce((sum, split) => sum + split.tokenBps, 0) !== 10_000) {
    throw new Error("FeeSplitter token shares do not total 10,000 bps");
  }
  return feeSplits;
}

export async function attestCompatibleFeeSplitter(
  client: PublicClient,
  feeSplitterAddress: Address,
  options: { blockNumber?: bigint } = {},
): Promise<TokenLaunchFeeSplitterSnapshot> {
  const address = getAddress(feeSplitterAddress);
  const code = await client.getCode({ address, ...(options.blockNumber === undefined ? {} : { blockNumber: options.blockNumber }) });
  if (!code || code === "0x") throw new Error("FeeSplitter has no bytecode");
  if (!matchesTokenLaunchRuntimeTemplate(code, FEE_SPLITTER_RUNTIME_TEMPLATE, FEE_SPLITTER_IMMUTABLE_REFERENCES)) {
    throw new Error("FeeSplitter is not the pinned upstream implementation");
  }
  const [positionManager, rawSplits] = await Promise.all([
    client.readContract({
      address,
      abi: feeSplitterReadAbi,
      functionName: "positionManager",
      ...(options.blockNumber === undefined ? {} : { blockNumber: options.blockNumber }),
    }),
    client.readContract({
      address,
      abi: feeSplitterReadAbi,
      functionName: "getSplits",
      ...(options.blockNumber === undefined ? {} : { blockNumber: options.blockNumber }),
    }),
  ]);
  return tokenLaunchFeeSplitterSnapshotSchema.parse({
    address,
    codeHash: keccak256(code),
    positionManager,
    feeSplits: validateFeeSplits(rawSplits),
  });
}

/**
 * Attest any deployment of the pinned upstream FeeSplitter + InstantLaunchStrategy
 * implementation. Constructor immutables may differ; executable logic may not.
 */
export async function attestCompatibleInstantLaunchStrategy(
  client: PublicClient,
  strategyAddress: Address,
  options: { blockNumber?: bigint } = {},
): Promise<TokenLaunchStrategySnapshot> {
  const chainId = await client.getChainId();
  if (chainId !== TOKEN_LAUNCH_CHAIN_ID) throw new Error(`Instant Launch strategy is on unsupported chain ${chainId}`);
  const block = options.blockNumber === undefined
    ? await client.getBlock()
    : await client.getBlock({ blockNumber: options.blockNumber });
  if (!block.hash) throw new Error("RPC did not return a block hash for strategy attestation");

  const strategy = getAddress(strategyAddress);
  const strategyCode = await client.getCode({ address: strategy, blockNumber: block.number });
  if (!strategyCode || strategyCode === "0x") throw new Error("Instant Launch strategy has no bytecode");
  if (!matchesTokenLaunchRuntimeTemplate(
    strategyCode,
    INSTANT_LAUNCH_STRATEGY_RUNTIME_TEMPLATE,
    INSTANT_LAUNCH_STRATEGY_IMMUTABLE_REFERENCES,
  )) {
    throw new Error("Strategy is not the pinned upstream InstantLaunchStrategy implementation");
  }

  const readStrategy = <TName extends "launcher" | "feeSplitter" | "beneficiaryVault" | "poolManager" | "positionManager" | "TOTAL_SUPPLY" | "LP_FEE" | "TICK_SPACING" | "MIN_LAUNCH_TICK" | "initialTick">(
    functionName: TName,
  ) => client.readContract({ address: strategy, abi: instantLaunchStrategyReadAbi, functionName, blockNumber: block.number });
  const [launcher, feeSplitterRaw, beneficiaryVault, poolManager, positionManager, totalSupply, lpFee, tickSpacing, minLaunchTick, initialTick] = await Promise.all([
    readStrategy("launcher"),
    readStrategy("feeSplitter"),
    readStrategy("beneficiaryVault"),
    readStrategy("poolManager"),
    readStrategy("positionManager"),
    readStrategy("TOTAL_SUPPLY"),
    readStrategy("LP_FEE"),
    readStrategy("TICK_SPACING"),
    readStrategy("MIN_LAUNCH_TICK"),
    readStrategy("initialTick"),
  ]);
  const expected = TOKEN_LAUNCH_DEPLOYMENT.components;
  if (!isAddressEqual(launcher, expected["launcher"]!.address)) throw new Error("Strategy targets a different LiquidityLauncher");
  if (!isAddressEqual(poolManager, expected["poolManager"]!.address)) throw new Error("Strategy targets a different PoolManager");
  if (!isAddressEqual(positionManager, expected["positionManager"]!.address)) throw new Error("Strategy targets a different PositionManager");

  const feeSplitter = getAddress(feeSplitterRaw);
  const splitter = await attestCompatibleFeeSplitter(client, feeSplitter, { blockNumber: block.number });
  if (!isAddressEqual(splitter.positionManager, positionManager)) throw new Error("FeeSplitter uses a different PositionManager");

  if (!isAddressEqual(beneficiaryVault, ZERO_ADDRESS)) {
    const vaultCode = await client.getCode({ address: beneficiaryVault, blockNumber: block.number });
    if (!vaultCode || vaultCode === "0x") throw new Error("BeneficiaryVault has no bytecode");
    const vaultPositionManager = await client.readContract({
      address: beneficiaryVault,
      abi: beneficiaryVaultReadAbi,
      functionName: "positionManager",
      blockNumber: block.number,
    });
    if (!isAddressEqual(vaultPositionManager, positionManager)) {
      throw new Error("BeneficiaryVault uses a different PositionManager");
    }
  }

  const feeSplits = splitter.feeSplits;
  const beneficiarySplit = feeSplits.find((split) => isAddressEqual(split.recipient, beneficiaryVault));
  return tokenLaunchStrategySnapshotSchema.parse({
    schemaVersion: 1,
    sourceCommit: TOKEN_LAUNCH_CONTRACT_SOURCE_COMMIT,
    source: canonicalStrategyAddress(strategy) ? "canonical" : "user_deployed",
    chainId: TOKEN_LAUNCH_CHAIN_ID,
    strategy,
    strategyCodeHash: keccak256(strategyCode),
    feeSplitter,
    feeSplitterCodeHash: splitter.codeHash,
    beneficiaryVault: getAddress(beneficiaryVault),
    launcher: getAddress(launcher),
    poolManager: getAddress(poolManager),
    positionManager: getAddress(positionManager),
    totalSupplyRaw: totalSupply.toString(),
    decimals: TOKEN_LAUNCH_DECIMALS,
    lpFee: Number(lpFee),
    tickSpacing: Number(tickSpacing),
    minLaunchTick: Number(minLaunchTick),
    initialTick: Number(initialTick),
    hooks: TOKEN_LAUNCH_HOOKS,
    quoteCurrency: TOKEN_LAUNCH_NATIVE_CURRENCY,
    beneficiaryVaultEnabled: !isAddressEqual(beneficiaryVault, ZERO_ADDRESS),
    beneficiaryNftStandard: isAddressEqual(beneficiaryVault, expected["beneficiaryVault"]!.address),
    beneficiaryNativeBps: beneficiarySplit?.nativeBps ?? 0,
    beneficiaryTokenBps: beneficiarySplit?.tokenBps ?? 0,
    feeSplits,
    attestedBlockNumber: block.number.toString(),
    attestedBlockHash: block.hash,
  });
}
