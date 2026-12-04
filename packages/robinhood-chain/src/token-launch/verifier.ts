import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  type Address,
  type Hex,
} from "viem";
import { domainHashedHex } from "@robinhood-agent/chain";
import {
  TOKEN_LAUNCH_CHAIN_ID,
} from "./constants.js";
import {
  TOKEN_LAUNCH_DEPLOYMENT,
  tokenLaunchComponent,
} from "./registry.js";
import type { TokenLaunchStrategySnapshot } from "./flexible-strategy.js";
import type { TokenLaunchCanonicalRequest, TokenLaunchMetadata } from "./schemas.js";
import type { TokenLaunchSdkBuild } from "./sdk.js";

export const ARCHER_LIQUIDITY_LAUNCHER_ABI = [
  // Errors can bubble through LiquidityLauncher.multicall from the launcher,
  // UERC20 factory, or InstantLaunchStrategy. Keeping the reviewed signatures
  // beside the independently verified call ABI lets eth_call failures be
  // classified without exposing raw revert bytes to users.
  { type: "error", name: "RecipientCannotBeZeroAddress", inputs: [] },
  { type: "error", name: "AllowanceNotFullyConsumed", inputs: [] },
  { type: "error", name: "TotalSupplyCannotBeZero", inputs: [] },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "OnlyLauncher", inputs: [] },
  { type: "error", name: "InvalidConfigData", inputs: [] },
  { type: "error", name: "InvalidSupply", inputs: [] },
  { type: "error", name: "InvalidTokenDecimals", inputs: [] },
  { type: "error", name: "InvalidTickRange", inputs: [] },
  {
    type: "error",
    name: "PositionManagerMismatch",
    inputs: [{ name: "mismatchedPositionManager", type: "address" }],
  },
  { type: "error", name: "InvalidPositions", inputs: [] },
  {
    type: "error",
    name: "InvalidFeeBeneficiary",
    inputs: [{ name: "feeBeneficiary", type: "address" }],
  },
  {
    type: "error",
    name: "TokenAmountMismatch",
    inputs: [
      { name: "received", type: "uint256" },
      { name: "expected", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "multicall",
    stateMutability: "payable",
    inputs: [{ name: "data", type: "bytes[]" }],
    outputs: [{ name: "results", type: "bytes[]" }],
  },
  {
    type: "function",
    name: "createToken",
    stateMutability: "payable",
    inputs: [
      { name: "factory", type: "address" },
      { name: "name", type: "string" },
      { name: "symbol", type: "string" },
      { name: "decimals", type: "uint8" },
      { name: "initialSupply", type: "uint128" },
      { name: "recipient", type: "address" },
      { name: "tokenData", type: "bytes" },
    ],
    outputs: [{ name: "tokenAddress", type: "address" }],
  },
  {
    type: "function",
    name: "distributeToken",
    stateMutability: "payable",
    inputs: [
      { name: "token", type: "address" },
      {
        name: "distribution",
        type: "tuple",
        components: [
          { name: "strategy", type: "address" },
          { name: "amount", type: "uint128" },
          { name: "configData", type: "bytes" },
        ],
      },
      { name: "salt", type: "bytes32" },
    ],
    outputs: [],
  },
] as const;

const metadataParameter = {
  name: "metadata",
  type: "tuple",
  components: [
    { name: "description", type: "string" },
    { name: "website", type: "string" },
    { name: "image", type: "string" },
    { name: "extraData", type: "bytes" },
  ],
} as const;

const instantConfigParameter = {
  name: "config",
  type: "tuple",
  components: [{ name: "feeBeneficiary", type: "address" }],
} as const;

export type VerifiedTokenLaunchCalldata = {
  tokenData: Hex;
  configData: Hex;
  nestedCalls: readonly [Hex, Hex];
  semanticDigest: Hex;
  strategyVariant: "canonical_fees_off" | "canonical_fees_on" | "user_deployed";
  strategy: Address;
  feeSplitter: Address;
  feeBeneficiary: Address | null;
  strategySnapshot: TokenLaunchStrategySnapshot;
};

function strategyVariant(snapshot: TokenLaunchStrategySnapshot): VerifiedTokenLaunchCalldata["strategyVariant"] {
  if (isAddressEqual(snapshot.strategy, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.strategy)) {
    return "canonical_fees_off";
  }
  if (isAddressEqual(snapshot.strategy, TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.strategy)) {
    return "canonical_fees_on";
  }
  return "user_deployed";
}

function equalHex(left: Hex, right: Hex): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function verifyTokenLaunchCalldata(input: {
  request: TokenLaunchCanonicalRequest;
  build: TokenLaunchSdkBuild;
  salt: Hex;
  metadata: TokenLaunchMetadata;
}): VerifiedTokenLaunchCalldata {
  const { request, build, salt, metadata } = input;
  const snapshot = build.strategySnapshot;
  if (request.chainId !== TOKEN_LAUNCH_CHAIN_ID || build.value !== 0n) throw new Error("Token launch must target chain 4663 with zero value");
  if (!isAddressEqual(build.to, snapshot.launcher)) throw new Error("Token launch target is not the strategy's attested launcher");

  const outer = decodeFunctionData({ abi: ARCHER_LIQUIDITY_LAUNCHER_ABI, data: build.data });
  if (outer.functionName !== "multicall") throw new Error("Token launch outer call must be LiquidityLauncher.multicall");
  const calls = outer.args[0];
  if (calls.length !== 2) throw new Error("Token launch multicall must contain exactly two calls");
  const [createCall, distributeCall] = calls;
  if (!createCall || !distributeCall) throw new Error("Token launch multicall is incomplete");
  const first = decodeFunctionData({ abi: ARCHER_LIQUIDITY_LAUNCHER_ABI, data: createCall });
  const second = decodeFunctionData({ abi: ARCHER_LIQUIDITY_LAUNCHER_ABI, data: distributeCall });
  if (first.functionName !== "createToken" || second.functionName !== "distributeToken") {
    throw new Error("Token launch calls must be createToken followed by distributeToken");
  }
  const [factory, name, symbol, decimals, initialSupply, recipient, tokenData] = first.args;
  const [token, distribution, decodedSalt] = second.args;
  const selectedVariant = strategyVariant(snapshot);
  const feeBeneficiary = build.encodedFeeBeneficiary;
  if (snapshot.beneficiaryVaultEnabled && !request.feeBeneficiary) {
    throw new Error("A fee beneficiary is required by the selected strategy");
  }
  if (isAddressEqual(feeBeneficiary, snapshot.launcher)) {
    throw new Error("The fee beneficiary cannot be the LiquidityLauncher");
  }
  const expectedMetadata = encodeAbiParameters([metadataParameter], [metadata]);
  const expectedConfig = encodeAbiParameters(
    [instantConfigParameter],
    [{ feeBeneficiary }],
  );

  if (!isAddressEqual(factory, tokenLaunchComponent("uerc20Factory").address)) throw new Error("Unexpected token factory");
  if (name !== request.name || symbol !== request.symbol || decimals !== snapshot.decimals) throw new Error("Token identity does not match the canonical request");
  if (initialSupply !== BigInt(snapshot.totalSupplyRaw)) throw new Error("Token supply does not match the selected strategy");
  if (!isAddressEqual(recipient, snapshot.launcher)) throw new Error("Initial supply must be minted to the launcher");
  if (!equalHex(tokenData, expectedMetadata)) throw new Error("Token metadata bytes do not match the canonical metadata");
  if (!isAddressEqual(token, build.predictedTokenAddress)) throw new Error("Distribution token differs from the predicted token");
  if (!isAddressEqual(distribution.strategy, snapshot.strategy)) throw new Error("Token launch strategy does not match the selected deployment");
  if (distribution.amount !== BigInt(snapshot.totalSupplyRaw)) throw new Error("The complete supply must be distributed to liquidity");
  if (!equalHex(distribution.configData, expectedConfig)) throw new Error("Creator-fee configuration does not match the canonical request");
  if (!equalHex(decodedSalt, salt)) throw new Error("Launch salt mismatch");

  const firstEncoded = encodeFunctionData({ abi: ARCHER_LIQUIDITY_LAUNCHER_ABI, functionName: "createToken", args: [factory, name, symbol, decimals, initialSupply, recipient, tokenData] });
  const secondEncoded = encodeFunctionData({ abi: ARCHER_LIQUIDITY_LAUNCHER_ABI, functionName: "distributeToken", args: [token, distribution, decodedSalt] });
  const outerEncoded = encodeFunctionData({ abi: ARCHER_LIQUIDITY_LAUNCHER_ABI, functionName: "multicall", args: [[firstEncoded, secondEncoded]] });
  if (!equalHex(firstEncoded, createCall) || !equalHex(secondEncoded, distributeCall) || !equalHex(outerEncoded, build.data)) {
    throw new Error("Token launch calldata is not canonically encoded");
  }
  const deploymentFingerprint = domainHashedHex(
    "archer:token-launch:deployment:v1:",
    TOKEN_LAUNCH_DEPLOYMENT,
  ) as Hex;
  const semanticDigest = domainHashedHex("archer:token-launch:semantic:v2:", {
    schemaVersion: 2,
    registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
    deploymentFingerprint,
    chainId: request.chainId,
    from: request.wallet,
    to: build.to,
    value: "0",
    calldata: build.data,
    canonicalLaunchMetadata: metadata,
    creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
    feeBeneficiary: snapshot.beneficiaryVaultEnabled ? feeBeneficiary : null,
    strategyVariant: selectedVariant,
    strategySnapshot: snapshot,
    strategy: snapshot.strategy,
    feeSplitter: snapshot.feeSplitter,
    salt,
  }) as Hex;
  return {
    tokenData,
    configData: distribution.configData,
    nestedCalls: [createCall, distributeCall],
    semanticDigest,
    strategyVariant: selectedVariant,
    strategy: snapshot.strategy,
    feeSplitter: snapshot.feeSplitter,
    feeBeneficiary: snapshot.beneficiaryVaultEnabled ? feeBeneficiary : null,
    strategySnapshot: snapshot,
  };
}

export function normalizeTokenLaunchAddress(value: string): Address {
  return getAddress(value);
}
