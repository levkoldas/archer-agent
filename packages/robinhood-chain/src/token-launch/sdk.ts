import { createRequire } from "node:module";
import type * as LiquidityLauncherSdk from "@uniswap/liquidity-launcher-sdk";
import type { PublicClient, Address, Hex } from "viem";
import { getAddress } from "viem";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_DECIMALS,
  TOKEN_LAUNCH_SDK_VERSION,
} from "./constants.js";
import {
  attestCompatibleInstantLaunchStrategy,
  type TokenLaunchStrategySnapshot,
} from "./flexible-strategy.js";
import { TOKEN_LAUNCH_DEPLOYMENT } from "./registry.js";
import { tokenLaunchComponent, tokenLaunchDeploymentVariant } from "./registry.js";
import { tokenLaunchMetadataSchema, type TokenLaunchCanonicalRequest } from "./schemas.js";

const require = createRequire(import.meta.url);
const sdk = require("@uniswap/liquidity-launcher-sdk") as typeof LiquidityLauncherSdk;

export type TokenLaunchSdkBuild = {
  predictedTokenAddress: Address;
  to: Address;
  data: Hex;
  value: 0n;
  poolId: Hex;
  poolKey: ReturnType<typeof sdk.getInstantLaunchPoolKey>;
  strategySnapshot: TokenLaunchStrategySnapshot;
  encodedFeeBeneficiary: Address;
};

export function assertPinnedTokenLaunchSdk(): void {
  const expected = TOKEN_LAUNCH_DEPLOYMENT;
  const launcher = sdk.getLauncherAddresses(TOKEN_LAUNCH_CHAIN_ID);
  if (
    !launcher?.uerc20Factory ||
    !launcher.positionManager ||
    getAddress(launcher.liquidityLauncher) !== tokenLaunchComponent("launcher").address ||
    getAddress(launcher.uerc20Factory) !== tokenLaunchComponent("uerc20Factory").address ||
    getAddress(launcher.permit2) !== tokenLaunchComponent("permit2").address ||
    getAddress(launcher.positionManager) !== tokenLaunchComponent("positionManager").address
  ) {
    throw new Error("Pinned SDK launcher contracts do not match the attested registry");
  }
  if (
    sdk.INSTANT_LAUNCH_TOKEN_DECIMALS !== TOKEN_LAUNCH_DECIMALS ||
    sdk.INSTANT_LAUNCH_TOTAL_SUPPLY_RAW !== expected.constants.totalSupplyRaw ||
    sdk.INSTANT_LAUNCH_POOL_LP_FEE !== expected.constants.lpFee
  ) {
    throw new Error(`Pinned SDK ${TOKEN_LAUNCH_SDK_VERSION} constants do not match the attested deployment`);
  }
  // SDK preset pointers can rotate independently of the approved contracts.
  // Periphery bytecode and fee allocations are attested on the chain.
  for (const [label, wanted] of Object.entries(expected.variants)) {
    const actual = sdk.getInstantLaunchDeployment(wanted.strategy);
    if (
      !actual ||
      actual.chainId !== TOKEN_LAUNCH_CHAIN_ID ||
      getAddress(actual.feeSplitter) !== wanted.feeSplitter ||
      actual.creatorFeesEnabled !== wanted.creatorFeesEnabled ||
      actual.creatorFeeNativeBps !== wanted.creatorFeeNativeBps ||
      actual.creatorFeeTokenBps !== wanted.creatorFeeTokenBps ||
      actual.tickSpacing !== expected.constants.tickSpacing ||
      actual.minLaunchTick !== expected.constants.minLaunchTick ||
      actual.initialTick !== expected.constants.initialTick
    ) {
      throw new Error(`Pinned SDK ${label} strategy metadata does not match the attested deployment`);
    }
  }
}

export async function predictTokenLaunchAddress(
  client: PublicClient,
  request: Pick<TokenLaunchCanonicalRequest, "wallet" | "name" | "symbol">,
): Promise<Address> {
  const call = sdk.predictInstantLaunchTokenAddressCall({ chainId: TOKEN_LAUNCH_CHAIN_ID, ...request });
  const predicted = await client.readContract(call);
  return getAddress(predicted as Address);
}

export async function buildTokenLaunch(
  client: PublicClient,
  request: TokenLaunchCanonicalRequest,
  salt: Hex,
  attestedSnapshot?: TokenLaunchStrategySnapshot,
): Promise<TokenLaunchSdkBuild> {
  assertPinnedTokenLaunchSdk();
  const metadata = tokenLaunchMetadataSchema.parse({
    description: request.description,
    website: request.website,
    image: request.image,
    extraData: request.metadataExtraData,
  });
  const predictedTokenAddress = await predictTokenLaunchAddress(client, request);
  const existingCode = await client.getCode({ address: predictedTokenAddress });
  if (existingCode && existingCode !== "0x") throw new Error("Predicted token address is already deployed");
  const selectedStrategy = getAddress(
    request.strategyAddress ?? tokenLaunchDeploymentVariant(request.creatorFeesEnabled).strategy,
  );
  const strategySnapshot = attestedSnapshot ?? await attestCompatibleInstantLaunchStrategy(client, selectedStrategy);
  if (strategySnapshot.strategy !== selectedStrategy) {
    throw new Error("Attested strategy does not match the selected strategy");
  }
  if (strategySnapshot.beneficiaryVaultEnabled && !request.feeBeneficiary) {
    throw new Error("This strategy requires a fee-beneficiary address");
  }
  const encodedFeeBeneficiary = getAddress(request.feeBeneficiary ?? request.wallet);
  const tokenData = sdk.encodeTokenData(metadata);
  const totalSupplyRaw = BigInt(strategySnapshot.totalSupplyRaw);
  const data = sdk.buildLaunchMulticall({
    liquidityLauncher: strategySnapshot.launcher,
    token: predictedTokenAddress,
    salt,
    acquire: {
      kind: "create",
      args: {
        factory: tokenLaunchComponent("uerc20Factory").address,
        name: request.name,
        symbol: request.symbol,
        decimals: strategySnapshot.decimals,
        initialSupply: totalSupplyRaw,
        recipient: strategySnapshot.launcher,
        tokenData,
      },
    },
    distributions: [{
      strategy: strategySnapshot.strategy,
      amount: totalSupplyRaw,
      configData: sdk.encodeInstantLaunchConfig({ feeBeneficiary: encodedFeeBeneficiary }),
    }],
  });
  const poolKey = sdk.getInstantLaunchPoolKey(predictedTokenAddress, strategySnapshot.tickSpacing);
  const poolId = sdk.getInstantLaunchPoolId(predictedTokenAddress, strategySnapshot.tickSpacing);
  return {
    predictedTokenAddress,
    to: strategySnapshot.launcher,
    data,
    value: 0n,
    poolId,
    poolKey,
    strategySnapshot,
    encodedFeeBeneficiary,
  };
}

export function tokenLaunchSdk() {
  return sdk;
}
