import { keccak_256 } from "@noble/hashes/sha3.js";

type SupportedWalletChain = {
  id: number;
  name: string;
  shortName: string;
};

/**
 * EVM networks Robinhood Wallet supports for dapp connections. Authentication
 * is chain-aware to prevent signatures from being silently replayed under a
 * different chain context, even though an EVM address is key-derived.
 */
export const SUPPORTED_WALLET_CHAINS = [
  { id: 1, name: "Ethereum", shortName: "Ethereum" },
  { id: 10, name: "OP Mainnet", shortName: "Optimism" },
  { id: 137, name: "Polygon", shortName: "Polygon" },
  { id: 8453, name: "Base", shortName: "Base" },
  { id: 42161, name: "Arbitrum One", shortName: "Arbitrum" },
  { id: 4663, name: "Robinhood Chain", shortName: "Robinhood Chain" },
] as const satisfies readonly SupportedWalletChain[];

const supportedChainIds = new Set<number>(SUPPORTED_WALLET_CHAINS.map((chain) => chain.id));

export function isSupportedWalletChain(chainId: number): boolean {
  return Number.isSafeInteger(chainId) && supportedChainIds.has(chainId);
}

export function walletChainName(chainId: number): string {
  return SUPPORTED_WALLET_CHAINS.find((chain) => chain.id === chainId)?.shortName ?? `Chain ${chainId}`;
}

export function isEthereumAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

/** Canonical EIP-55 representation used for every wallet identity we emit. */
export function toChecksumEthereumAddress(address: string): string {
  if (!isEthereumAddress(address)) throw new Error("Invalid Ethereum address");
  const lower = address.slice(2).toLowerCase();
  const hash = Buffer.from(keccak_256(new TextEncoder().encode(lower))).toString("hex");
  let checksummed = "0x";
  for (let index = 0; index < lower.length; index += 1) {
    const char = lower[index] as string;
    checksummed += Number.parseInt(hash[index] as string, 16) >= 8 ? char.toUpperCase() : char;
  }
  return checksummed;
}

export function abbreviateWalletAddress(address: string): string {
  return address.length >= 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

type SiweMessagePurpose = "signin" | "link";

export function buildSiweMessage(input: {
  domain: string;
  address: string;
  uri: string;
  chainId: number;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
  appName: string;
  purpose: SiweMessagePurpose;
  resource?: string;
}): string {
  if (!input.domain || input.domain.includes("\n")) throw new Error("Invalid SIWE domain");
  if (!isEthereumAddress(input.address)) throw new Error("Invalid Ethereum address");
  if (!isSupportedWalletChain(input.chainId)) throw new Error("Unsupported wallet chain");
  if (!/^[A-Za-z0-9]{8,250}$/.test(input.nonce)) throw new Error("Invalid SIWE nonce");

  const statement =
    input.purpose === "link"
      ? `Link this wallet to your ${input.appName} account. This does not connect or authorize a Robinhood brokerage account or any trade.`
      : `Sign in to ${input.appName}. This does not connect or authorize a Robinhood brokerage account or any trade.`;

  const lines = [
    `${input.domain} wants you to sign in with your Ethereum account:`,
    input.address,
    "",
    statement,
    "",
    `URI: ${input.uri}`,
    "Version: 1",
    `Chain ID: ${input.chainId}`,
    `Nonce: ${input.nonce}`,
    `Issued At: ${input.issuedAt}`,
    `Expiration Time: ${input.expirationTime}`,
  ];

  if (input.resource) {
    lines.push("Resources:", `- ${input.resource}`);
  }
  return lines.join("\n");
}
