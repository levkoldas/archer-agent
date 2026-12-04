import { getAddress, type Address, type PublicClient } from "viem";

const BENEFICIARY_VAULT_READ_ABI = [
  {
    type: "function",
    name: "ownerOf",
    stateMutability: "view",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "owner", type: "address" }],
  },
  {
    type: "function",
    name: "amounts",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [
      { name: "currency0Amount", type: "uint128" },
      { name: "currency1Amount", type: "uint128" },
    ],
  },
] as const;

export type TokenLaunchCreatorFeeState = {
  beneficiaryVault: Address;
  feeSplitter: Address;
  beneficiaryTokenId: string;
  currentOwner: Address;
  claimableNativeWei: string;
  claimableTokenRaw: string;
};

/** Read-only claim state. Fee collection and claiming remain explicit owner transactions. */
export async function readTokenLaunchCreatorFeeState(
  client: PublicClient,
  beneficiaryTokenId: bigint,
  contracts: { beneficiaryVault: Address; feeSplitter: Address },
): Promise<TokenLaunchCreatorFeeState> {
  const beneficiaryVault = getAddress(contracts.beneficiaryVault);
  const [owner, amounts] = await Promise.all([
    client.readContract({
      address: beneficiaryVault,
      abi: BENEFICIARY_VAULT_READ_ABI,
      functionName: "ownerOf",
      args: [beneficiaryTokenId],
    }),
    client.readContract({
      address: beneficiaryVault,
      abi: BENEFICIARY_VAULT_READ_ABI,
      functionName: "amounts",
      args: [beneficiaryTokenId],
    }),
  ]);
  return {
    beneficiaryVault,
    feeSplitter: getAddress(contracts.feeSplitter),
    beneficiaryTokenId: beneficiaryTokenId.toString(),
    currentOwner: getAddress(owner),
    claimableNativeWei: amounts[0].toString(),
    claimableTokenRaw: amounts[1].toString(),
  };
}
