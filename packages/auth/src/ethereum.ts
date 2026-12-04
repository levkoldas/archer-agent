import "server-only";

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { getEnv } from "@robinhood-agent/config";
import { isEthereumAddress, isSupportedWalletChain, toChecksumEthereumAddress } from "./wallet.js";

const encoder = new TextEncoder();
const EIP1271_MAGIC_VALUE = "0x1626ba7e";
const EIP1271_SELECTOR = "1626ba7e";

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function hexToBytes(value: string, maxBytes = Number.POSITIVE_INFINITY): Uint8Array {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(value)) throw new Error("Invalid hex value");
  const hex = value.slice(2);
  if (hex.length / 2 > maxBytes) throw new Error("Hex value is too long");
  return Uint8Array.from({ length: hex.length / 2 }, (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16));
}

function bytesToHex(value: Uint8Array): string {
  return Buffer.from(value).toString("hex");
}

function uint256Hex(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid uint256 value");
  return value.toString(16).padStart(64, "0");
}

/** EIP-191 personal_sign digest used by SIWE wallet signatures. */
function ethereumPersonalMessageDigest(message: string): Uint8Array {
  const messageBytes = encoder.encode(message);
  const prefix = encoder.encode(`\x19Ethereum Signed Message:\n${messageBytes.length}`);
  return keccak_256(concatBytes(prefix, messageBytes));
}

function recoverEthereumAddress(message: string, signature: string, digest?: Uint8Array): string | null {
  try {
    const signatureBytes = hexToBytes(signature, 65);
    if (signatureBytes.length !== 65) return null;
    let recovery = signatureBytes[64] as number;
    if (recovery === 27 || recovery === 28) recovery -= 27;
    // Ethereum personal_sign/ecrecover signatures use parity recovery ids 0/1
    // (or legacy 27/28). Do not accept the wider SEC1 recovery-id space.
    if (recovery !== 0 && recovery !== 1) return null;

    const recoveredSignature = new Uint8Array(65);
    recoveredSignature[0] = recovery;
    recoveredSignature.set(signatureBytes.subarray(0, 64), 1);
    const recoveredDigest = digest ?? ethereumPersonalMessageDigest(message);
    const publicKey = secp256k1.recoverPublicKey(recoveredSignature, recoveredDigest, { prehash: false });
    const uncompressed = secp256k1.Point.fromBytes(publicKey).toBytes(false);
    const addressBytes = keccak_256(uncompressed.subarray(1)).subarray(12);
    return toChecksumEthereumAddress(`0x${bytesToHex(addressBytes)}`);
  } catch {
    return null;
  }
}

function rpcUrlForChain(chainId: number): string | undefined {
  const env = getEnv();
  switch (chainId) {
    case 1:
      return env.SIWE_ERC1271_RPC_ETHEREUM;
    case 10:
      return env.SIWE_ERC1271_RPC_OPTIMISM;
    case 137:
      return env.SIWE_ERC1271_RPC_POLYGON;
    case 8453:
      return env.SIWE_ERC1271_RPC_BASE;
    case 42161:
      return env.SIWE_ERC1271_RPC_ARBITRUM;
    case 4663:
      return env.SIWE_ERC1271_RPC_ROBINHOOD_CHAIN;
    default:
      return undefined;
  }
}

function encodeEip1271Call(digest: Uint8Array, signature: string): string {
  const signatureBytes = hexToBytes(signature, 4096);
  const paddedLength = Math.ceil(signatureBytes.length / 32) * 32;
  const padded = new Uint8Array(paddedLength);
  padded.set(signatureBytes);
  return `0x${EIP1271_SELECTOR}${bytesToHex(digest)}${uint256Hex(64)}${uint256Hex(signatureBytes.length)}${bytesToHex(padded)}`;
}

async function verifyContractSignature(input: {
  address: string;
  chainId: number;
  digest: Uint8Array;
  signature: string;
}): Promise<boolean> {
  const rpcUrl = rpcUrlForChain(input.chainId);
  if (!rpcUrl) return false;

  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_call",
        params: [
          {
            to: input.address,
            data: encodeEip1271Call(input.digest, input.signature),
          },
          "latest",
        ],
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return false;
    const payload = (await response.json()) as { result?: string; error?: unknown };
    return typeof payload.result === "string" && payload.result.toLowerCase().startsWith(EIP1271_MAGIC_VALUE);
  } catch {
    return false;
  }
}

/**
 * Verify a SIWE personal_sign signature. EOAs are verified locally. When an
 * operator configures an RPC for the selected chain, ERC-1271 smart-account
 * signatures are also accepted through a read-only eth_call.
 */
export async function verifyEthereumMessage(input: {
  message: string;
  signature: string;
  address: string;
  chainId: number;
}): Promise<boolean> {
  if (!isEthereumAddress(input.address) || !isSupportedWalletChain(input.chainId)) return false;
  const expectedAddress = toChecksumEthereumAddress(input.address);
  // The EIP-191 digest is computed once and shared between the ecrecover
  // path and the ERC-1271 contract path instead of hashing the message twice.
  const digest = ethereumPersonalMessageDigest(input.message);
  const recovered = recoverEthereumAddress(input.message, input.signature, digest);
  if (recovered?.toLowerCase() === expectedAddress.toLowerCase()) return true;

  return verifyContractSignature({
    address: expectedAddress,
    chainId: input.chainId,
    digest,
    signature: input.signature,
  });
}

export { toChecksumEthereumAddress } from "./wallet.js";
