import {
  decodeEventLog,
  encodeAbiParameters,
  getAddress,
  isAddressEqual,
  keccak256,
  type Address,
  type Hex,
  type Log,
} from "viem";
import {
  TOKEN_LAUNCH_NATIVE_CURRENCY,
} from "./constants.js";
import type { TokenLaunchStrategySnapshot } from "./flexible-strategy.js";
import { tokenLaunchPoolKeySchema, type TokenLaunchPoolKey } from "./schemas.js";

export const launcherEvents = [
  { type: "event", name: "TokenCreated", inputs: [{ name: "tokenAddress", type: "address", indexed: true }] },
  {
    type: "event", name: "TokenDistributed", inputs: [
      { name: "tokenAddress", type: "address", indexed: true },
      { name: "strategy", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
] as const;

export const strategyEvents = [{
  type: "event", name: "TokenLaunched", inputs: [
    { name: "poolId", type: "bytes32", indexed: true },
    { name: "token", type: "address", indexed: true },
    { name: "finalPositionRecipient", type: "address", indexed: true },
    { name: "key", type: "tuple", indexed: false, components: [
      { name: "currency0", type: "address" },
      { name: "currency1", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "tickSpacing", type: "int24" },
      { name: "hooks", type: "address" },
    ] },
  ],
}] as const;

const erc721TransferEvents = [{
  type: "event",
  name: "Transfer",
  inputs: [
    { name: "from", type: "address", indexed: true },
    { name: "to", type: "address", indexed: true },
    { name: "id", type: "uint256", indexed: true },
  ],
}] as const;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

export type ReconciledTokenLaunchEvents = {
  tokenAddress: Address;
  poolId: Hex;
  poolKey: TokenLaunchPoolKey;
  strategyVariant: "canonical_fees_off" | "canonical_fees_on" | "user_deployed";
  strategy: Address;
  feeSplitter: Address;
  feeBeneficiary: Address | null;
  beneficiaryTokenId: string | null;
};

const poolKeyParameter = {
  type: "tuple",
  components: [
    { name: "currency0", type: "address" },
    { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" },
    { name: "hooks", type: "address" },
  ],
} as const;

/** Archer-owned v4 PoolId computation; deliberately independent of the launcher SDK. */
export function computeTokenLaunchPoolId(poolKey: TokenLaunchPoolKey): Hex {
  return keccak256(encodeAbiParameters([poolKeyParameter], [poolKey]));
}

export function reconcileTokenLaunchEvents(
  logs: readonly Log[],
  expected: {
    tokenAddress: Address;
    poolId: Hex;
    feeBeneficiary: Address | null;
    strategyVariant: ReconciledTokenLaunchEvents["strategyVariant"];
    strategySnapshot: TokenLaunchStrategySnapshot;
  },
): ReconciledTokenLaunchEvents {
  const snapshot = expected.strategySnapshot;
  if ((snapshot.beneficiaryVaultEnabled && !expected.feeBeneficiary) ||
      (!snapshot.beneficiaryVaultEnabled && expected.feeBeneficiary !== null)) {
    throw new Error("Expected creator-fee receipt configuration is inconsistent");
  }
  let created = 0;
  let distributed = 0;
  let launched = 0;
  let beneficiaryMints = 0;
  let matchingBeneficiaryMints = 0;
  let positionCustodyTransfers = 0;
  let beneficiaryTokenId: bigint | undefined;
  let positionTokenId: bigint | undefined;
  let emittedPoolKey: TokenLaunchPoolKey | undefined;
  for (const log of logs) {
    if (isAddressEqual(log.address, snapshot.launcher)) {
      try {
        const decoded = decodeEventLog({ abi: launcherEvents, data: log.data, topics: log.topics, strict: true });
        if (decoded.eventName === "TokenCreated" && isAddressEqual(decoded.args.tokenAddress, expected.tokenAddress)) created += 1;
        if (decoded.eventName === "TokenDistributed" && isAddressEqual(decoded.args.tokenAddress, expected.tokenAddress) && isAddressEqual(decoded.args.strategy, snapshot.strategy) && decoded.args.amount === BigInt(snapshot.totalSupplyRaw)) distributed += 1;
      } catch {
        // Other launcher events are intentionally ignored.
      }
    }
    if (isAddressEqual(log.address, snapshot.strategy)) {
      try {
        const decoded = decodeEventLog({ abi: strategyEvents, data: log.data, topics: log.topics, strict: true });
        const poolKey = tokenLaunchPoolKeySchema.parse(decoded.args.key);
        const locallyComputedPoolId = computeTokenLaunchPoolId(poolKey);
        if (
          decoded.eventName === "TokenLaunched" &&
          decoded.args.poolId.toLowerCase() === expected.poolId.toLowerCase() &&
          decoded.args.poolId.toLowerCase() === locallyComputedPoolId.toLowerCase() &&
          isAddressEqual(decoded.args.token, expected.tokenAddress) &&
          isAddressEqual(decoded.args.finalPositionRecipient, snapshot.feeSplitter) &&
          isAddressEqual(poolKey.currency0, TOKEN_LAUNCH_NATIVE_CURRENCY) &&
          isAddressEqual(poolKey.currency1, expected.tokenAddress) &&
          poolKey.fee === snapshot.lpFee &&
          poolKey.tickSpacing === snapshot.tickSpacing &&
          isAddressEqual(poolKey.hooks, snapshot.hooks)
        ) {
          launched += 1;
          emittedPoolKey = poolKey;
        }
      } catch {
        // Other strategy events are intentionally ignored.
      }
    }
    if (snapshot.beneficiaryNftStandard && isAddressEqual(log.address, snapshot.beneficiaryVault)) {
      try {
        const decoded = decodeEventLog({ abi: erc721TransferEvents, data: log.data, topics: log.topics, strict: true });
        if (decoded.eventName === "Transfer" && isAddressEqual(decoded.args.from, ZERO_ADDRESS)) {
          beneficiaryMints += 1;
          if (expected.feeBeneficiary && isAddressEqual(decoded.args.to, expected.feeBeneficiary)) {
            matchingBeneficiaryMints += 1;
            beneficiaryTokenId = decoded.args.id;
          }
        }
      } catch {
        // Non-ERC721 vault events are intentionally ignored.
      }
    }
    if (isAddressEqual(log.address, snapshot.positionManager)) {
      try {
        const decoded = decodeEventLog({ abi: erc721TransferEvents, data: log.data, topics: log.topics, strict: true });
        if (
          decoded.eventName === "Transfer" &&
          isAddressEqual(decoded.args.from, snapshot.strategy) &&
          isAddressEqual(decoded.args.to, snapshot.feeSplitter)
        ) {
          positionCustodyTransfers += 1;
          positionTokenId = decoded.args.id;
        }
      } catch {
        // Non-ERC721 PositionManager events are intentionally ignored.
      }
    }
  }
  const expectedBeneficiaryMints = snapshot.beneficiaryNftStandard ? 1 : 0;
  if (
    created !== 1 ||
    distributed !== 1 ||
    launched !== 1 ||
    !emittedPoolKey ||
    positionCustodyTransfers !== 1 ||
    positionTokenId === undefined ||
    beneficiaryMints !== expectedBeneficiaryMints ||
    matchingBeneficiaryMints !== expectedBeneficiaryMints ||
    (snapshot.beneficiaryNftStandard &&
      (beneficiaryTokenId === undefined || beneficiaryTokenId !== positionTokenId))
  ) {
    throw new Error(
      `Token launch receipt event mismatch (created=${created}, distributed=${distributed}, launched=${launched}, positionCustodyTransfers=${positionCustodyTransfers}, beneficiaryMints=${beneficiaryMints}, matchingBeneficiaryMints=${matchingBeneficiaryMints})`,
    );
  }
  return {
    tokenAddress: getAddress(expected.tokenAddress),
    poolId: computeTokenLaunchPoolId(emittedPoolKey),
    poolKey: emittedPoolKey,
    strategyVariant: expected.strategyVariant,
    strategy: snapshot.strategy,
    feeSplitter: snapshot.feeSplitter,
    feeBeneficiary: snapshot.beneficiaryVaultEnabled ? getAddress(expected.feeBeneficiary!) : null,
    beneficiaryTokenId: beneficiaryTokenId?.toString() ?? null,
  };
}
