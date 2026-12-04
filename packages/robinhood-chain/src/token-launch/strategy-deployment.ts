import {
  concatHex,
  encodeDeployData,
  getAddress,
  getCreate2Address,
  isAddressEqual,
  keccak256,
  type Address,
  type Hex,
} from "viem";
import {
  FEE_SPLITTER_CREATION_CODE,
  INSTANT_LAUNCH_STRATEGY_CREATION_CODE,
  TOKEN_LAUNCH_CONTRACT_SOURCE_COMMIT,
} from "./artifacts.generated.js";
import {
  TOKEN_LAUNCH_CREATE2_DEPLOYER,
  TOKEN_LAUNCH_MIN_TICK,
  TOKEN_LAUNCH_TICK_SPACING,
} from "./constants.js";
import { tokenLaunchComponent } from "./registry.js";
import {
  tokenLaunchStrategyProfileInputSchema,
  type TokenLaunchStrategyProfileInput,
} from "./schemas.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;
const MAX_INITIAL_TICK = 251_325;

const feeSplitterConstructorAbi = [
  {
    type: "constructor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_positionManager", type: "address" },
      {
        name: "splits_",
        type: "tuple[]",
        components: [
          { name: "recipient", type: "address" },
          { name: "nativeBps", type: "uint16" },
          { name: "tokenBps", type: "uint16" },
          { name: "useCallback", type: "bool" },
        ],
      },
    ],
  },
] as const;

const instantLaunchStrategyConstructorAbi = [
  {
    type: "constructor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_launcher", type: "address" },
      { name: "_positionManager", type: "address" },
      { name: "_poolManager", type: "address" },
      { name: "_feeSplitter", type: "address" },
      { name: "_beneficiaryVault", type: "address" },
      { name: "_initialTick", type: "int24" },
    ],
  },
] as const;

export type TokenLaunchCreate2Deployment = {
  contract: "fee_splitter" | "instant_launch_strategy";
  deployer: Address;
  salt: Hex;
  initCode: Hex;
  initCodeHash: Hex;
  predictedAddress: Address;
  transactionData: Hex;
  value: 0n;
};

export type TokenLaunchStrategyDeploymentPlan = {
  schemaVersion: 1;
  sourceCommit: typeof TOKEN_LAUNCH_CONTRACT_SOURCE_COMMIT;
  label: string;
  beneficiaryVault: Address;
  initialTick: number;
  feeSplits: TokenLaunchStrategyProfileInput["feeSplits"];
  feeSplitter: TokenLaunchCreate2Deployment;
  strategy: TokenLaunchCreate2Deployment;
};

function defaultSalt(label: string, purpose: string): Hex {
  return keccak256(new TextEncoder().encode(`archer:user-token-launch:${purpose}:${label}:${crypto.randomUUID()}`));
}

function create2Deployment(
  contract: TokenLaunchCreate2Deployment["contract"],
  salt: Hex,
  initCode: Hex,
): TokenLaunchCreate2Deployment {
  const initCodeHash = keccak256(initCode);
  return {
    contract,
    deployer: TOKEN_LAUNCH_CREATE2_DEPLOYER,
    salt,
    initCode,
    initCodeHash,
    predictedAddress: getAddress(getCreate2Address({
      from: TOKEN_LAUNCH_CREATE2_DEPLOYER,
      salt,
      bytecodeHash: initCodeHash,
    })),
    transactionData: concatHex([salt, initCode]),
    value: 0n,
  };
}

/**
 * Build the two wallet transactions used by Uniswap's own deterministic
 * deployment flow. Every economic input remains user-selected; only Solidity
 * constructor invariants are checked here so an impossible deployment is not
 * offered for signature.
 */
export function buildTokenLaunchStrategyDeployment(
  rawInput: TokenLaunchStrategyProfileInput,
): TokenLaunchStrategyDeploymentPlan {
  const input = tokenLaunchStrategyProfileInputSchema.parse(rawInput);
  if (
    input.initialTick % TOKEN_LAUNCH_TICK_SPACING !== 0 ||
    input.initialTick <= TOKEN_LAUNCH_MIN_TICK ||
    input.initialTick > MAX_INITIAL_TICK
  ) {
    throw new Error(
      `Opening tick must be divisible by ${TOKEN_LAUNCH_TICK_SPACING} and within (${TOKEN_LAUNCH_MIN_TICK}, ${MAX_INITIAL_TICK}]`,
    );
  }
  const beneficiaryVault = getAddress(input.beneficiaryVault);
  if (input.feeSplits.some((split) => isAddressEqual(split.recipient, ZERO_ADDRESS))) {
    throw new Error("FeeSplitter recipients cannot be the zero address");
  }
  const positionManager = tokenLaunchComponent("positionManager").address;
  const feeSplitterSalt = input.feeSplitterSalt ?? defaultSalt(input.label, "fee-splitter");
  const feeSplitterInitCode = encodeDeployData({
    abi: feeSplitterConstructorAbi,
    bytecode: FEE_SPLITTER_CREATION_CODE,
    args: [positionManager, input.feeSplits],
  });
  const feeSplitter = create2Deployment("fee_splitter", feeSplitterSalt, feeSplitterInitCode);
  const strategySalt = input.strategySalt ?? defaultSalt(input.label, "strategy");
  const strategyInitCode = encodeDeployData({
    abi: instantLaunchStrategyConstructorAbi,
    bytecode: INSTANT_LAUNCH_STRATEGY_CREATION_CODE,
    args: [
      tokenLaunchComponent("launcher").address,
      positionManager,
      tokenLaunchComponent("poolManager").address,
      feeSplitter.predictedAddress,
      beneficiaryVault,
      input.initialTick,
    ],
  });
  const strategy = create2Deployment("instant_launch_strategy", strategySalt, strategyInitCode);
  if (isAddressEqual(strategy.predictedAddress, ZERO_ADDRESS)) {
    throw new Error("The predicted strategy address is invalid");
  }

  return {
    schemaVersion: 1,
    sourceCommit: TOKEN_LAUNCH_CONTRACT_SOURCE_COMMIT,
    label: input.label,
    beneficiaryVault,
    initialTick: input.initialTick,
    feeSplits: input.feeSplits,
    feeSplitter,
    strategy,
  };
}
