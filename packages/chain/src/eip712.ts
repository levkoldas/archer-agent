/**
 * EIP-712 typed-data helpers (§7.3, §11 TypedDataPlan). Signing always
 * happens in the user's wallet; the server only constructs and verifies.
 */
import {
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";

interface TypedDataDomain {
  name?: string;
  version?: string;
  chainId?: number;
  verifyingContract?: Address;
  salt?: Hex;
}

interface TypedDataTypes {
  [key: string]: { name: string; type: string }[];
}

function viemTypedDataTypes(types: TypedDataTypes): TypedDataTypes {
  // Wallet JSON-RPC payloads commonly include EIP712Domain explicitly, but
  // viem derives the domain separator from `domain` and expects that synthetic
  // type to be omitted for hashing/recovery. Keep the stored/provider payload
  // untouched and normalize only at the viem verification boundary.
  const normalized = { ...types };
  delete normalized["EIP712Domain"];
  return normalized;
}

export async function recoverTypedDataSigner(
  domain: TypedDataDomain,
  types: TypedDataTypes,
  primaryType: string,
  message: Record<string, unknown>,
  signature: Hex,
): Promise<Address> {
  return recoverTypedDataAddress({ domain, types: viemTypedDataTypes(types), primaryType, message, signature });
}
