import { encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { ARCHER_LIQUIDITY_LAUNCHER_ABI } from "./verifier.js";
import {
  tokenLaunchComposerInputSchema,
  type TokenLaunchComposerCall,
  type TokenLaunchComposerInput,
} from "./schemas.js";

const nativeDistributionAbi = [{
  type: "function",
  name: "distributeWithNative",
  stateMutability: "payable",
  inputs: [
    { name: "strategy", type: "address" },
    { name: "configData", type: "bytes" },
    { name: "salt", type: "bytes32" },
    { name: "nativeAmount", type: "uint256" },
  ],
  outputs: [],
}] as const;

const depositTokenAbi = [{
  type: "function",
  name: "depositToken",
  stateMutability: "payable",
  inputs: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint160" },
  ],
  outputs: [],
}] as const;

export type BuiltTokenLaunchComposer = {
  launcher: Address;
  value: bigint;
  data: Hex;
  nestedCalls: Hex[];
  summaries: Array<Record<string, string | number>>;
};

function encodeCall(call: TokenLaunchComposerCall): Hex {
  switch (call.kind) {
    case "create_token":
      return encodeFunctionData({
        abi: ARCHER_LIQUIDITY_LAUNCHER_ABI,
        functionName: "createToken",
        args: [
          call.factory,
          call.name,
          call.symbol,
          call.decimals,
          BigInt(call.initialSupplyRaw),
          call.recipient,
          call.tokenData,
        ],
      });
    case "deposit_token":
      return encodeFunctionData({
        abi: depositTokenAbi,
        functionName: "depositToken",
        args: [call.token, BigInt(call.amountRaw)],
      });
    case "distribute_token":
      return encodeFunctionData({
        abi: ARCHER_LIQUIDITY_LAUNCHER_ABI,
        functionName: "distributeToken",
        args: [call.token, {
          strategy: call.strategy,
          amount: BigInt(call.amountRaw),
          configData: call.configData,
        }, call.salt],
      });
    case "distribute_native":
      return encodeFunctionData({
        abi: nativeDistributionAbi,
        functionName: "distributeWithNative",
        args: [call.strategy, call.configData, call.salt, BigInt(call.nativeAmountWei)],
      });
    case "raw_call":
      return call.data;
  }
}

function summarizeCall(call: TokenLaunchComposerCall): Record<string, string | number> {
  switch (call.kind) {
    case "create_token":
      return {
        kind: call.kind,
        factory: call.factory,
        name: call.name,
        symbol: call.symbol,
        decimals: call.decimals,
        initialSupplyRaw: call.initialSupplyRaw,
        recipient: call.recipient,
      };
    case "deposit_token":
      return { kind: call.kind, token: call.token, amountRaw: call.amountRaw };
    case "distribute_token":
      return {
        kind: call.kind,
        token: call.token,
        strategy: call.strategy,
        amountRaw: call.amountRaw,
        salt: call.salt,
      };
    case "distribute_native":
      return {
        kind: call.kind,
        strategy: call.strategy,
        nativeAmountWei: call.nativeAmountWei,
        salt: call.salt,
      };
    case "raw_call":
      return { kind: call.kind, label: call.label, selector: call.data.slice(0, 10) };
  }
}

/** Compose any ordered LiquidityLauncher multicall supported by the deployed contract. */
export function buildTokenLaunchComposer(rawInput: TokenLaunchComposerInput): BuiltTokenLaunchComposer {
  const input = tokenLaunchComposerInputSchema.parse(rawInput);
  const nestedCalls = input.calls.map(encodeCall);
  const data = encodeFunctionData({
    abi: ARCHER_LIQUIDITY_LAUNCHER_ABI,
    functionName: "multicall",
    args: [nestedCalls],
  });
  return {
    launcher: getAddress(input.launcher),
    value: BigInt(input.valueWei),
    data,
    nestedCalls,
    summaries: input.calls.map(summarizeCall),
  };
}
