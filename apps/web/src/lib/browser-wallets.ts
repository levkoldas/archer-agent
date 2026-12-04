"use client";

/**
 * Browser wallet layer (§7.2, §7.3). Reduced to application-specific
 * wrappers around Wagmi/Reown/viem — the hand-rolled EIP-6963 stack is
 * replaced by Reown AppKit + Wagmi. SIWE authentication semantics stay in
 * `@robinhood-agent/auth`; transaction authorization remains separate from
 * authentication.
 *
 * Robinhood Chain onboarding (§7.4): when chain 4663 is absent the wallet is
 * asked to add the network, never redirected to Ethereum.
 */
import {
  isSupportedWalletChain,
  SUPPORTED_WALLET_CHAINS,
  toChecksumEthereumAddress,
} from "@robinhood-agent/auth/wallet";
import { robinhood } from "viem/chains";
import { getAddress, verifyMessage, type Address, type Hex } from "viem";

type Eip1193RequestArguments = { method: string; params?: readonly unknown[] | object };
export type Eip1193Provider = {
  request(args: Eip1193RequestArguments): Promise<unknown>;
};

/**
 * Customer-safe failures produced by the browser-wallet boundary. Provider
 * errors can contain extension internals, RPC URLs, or other implementation
 * details, so callers should only render messages from this error type.
 */
export class WalletInteractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletInteractionError";
  }
}

function providerErrorCode(error: unknown): number | string | undefined {
  const direct = (error as { code?: number | string } | null | undefined)?.code;
  if (direct !== undefined) return direct;
  return (error as { cause?: { code?: number | string } } | null | undefined)?.cause?.code;
}

function isRejectedProviderRequest(error: unknown): boolean {
  const code = providerErrorCode(error);
  return code === 4001 || code === "ACTION_REJECTED";
}

function isPendingProviderRequest(error: unknown): boolean {
  const code = providerErrorCode(error);
  return code === -32002 || code === "-32002";
}

function isUnsupportedProviderRequest(error: unknown): boolean {
  const code = providerErrorCode(error);
  return code === -32601 || code === "-32601" || code === 4200 || code === "4200";
}

function isInsufficientFundsError(error: unknown): boolean {
  const direct = (error as { message?: unknown } | null | undefined)?.message;
  const message =
    typeof direct === "string"
      ? direct
      : (error as { cause?: { message?: unknown } } | null | undefined)?.cause?.message;
  return typeof message === "string" && /insufficient funds|insufficient balance/i.test(message);
}

/** Convert raw connector/provider errors into customer-safe wallet failures. */
export function asWalletInteractionError(error: unknown, fallback: string): WalletInteractionError {
  if (error instanceof WalletInteractionError) return error;
  if (isRejectedProviderRequest(error)) return new WalletInteractionError("Wallet request cancelled.");
  if (isPendingProviderRequest(error)) {
    return new WalletInteractionError(
      "A wallet request is already open. Complete or dismiss it in your wallet, then try again.",
    );
  }
  if (isInsufficientFundsError(error)) {
    return new WalletInteractionError("This wallet does not have enough ETH to cover the network fee.");
  }
  if (isUnsupportedProviderRequest(error)) {
    return new WalletInteractionError("This wallet does not support the requested operation.");
  }
  return new WalletInteractionError(fallback);
}

/** Resolve the exact EIP-1193 provider owned by the active Wagmi connector. */
export async function providerFromConnector(
  connector: { getProvider: () => Promise<unknown> } | undefined,
): Promise<Eip1193Provider> {
  if (!connector) {
    throw new WalletInteractionError("No connected wallet provider is available. Connect your wallet and try again.");
  }
  let provider: unknown;
  try {
    provider = await connector.getProvider();
  } catch (error) {
    throw asWalletInteractionError(error, "Unable to access the connected wallet. Reconnect it and try again.");
  }
  if (!provider || typeof (provider as { request?: unknown }).request !== "function") {
    throw new WalletInteractionError("The connected wallet did not provide a compatible EVM provider.");
  }
  return provider as Eip1193Provider;
}

function supportedNetworkMessage(chainId: number): string {
  const chain = Number.isSafeInteger(chainId) ? ` (chain ${chainId})` : "";
  const supported = SUPPORTED_WALLET_CHAINS.map((network) => network.shortName).join(", ");
  return `This wallet is on an unsupported network${chain}. Switch it to one of the supported networks (${supported}) and try again.`;
}

/**
 * Application-owned, client-facing Robinhood Chain RPC for wallet onboarding.
 * Configured via NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL (e.g. the app's
 * /api/chain/rpc gateway backed by the server-side Alchemy endpoint). The
 * public Robinhood RPC is NEVER advertised to wallets; when this override is
 * unset, the current deployment's same-origin gateway is used.
 */
const configuredClientRpcUrl = process.env.NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL ?? "";

export const ROBINHOOD_CHAIN = {
  id: robinhood.id,
  name: robinhood.name,
  rpcUrl: configuredClientRpcUrl,
  explorer: robinhood.blockExplorers?.default.url ?? "https://robinhoodchain.blockscout.com",
};

/** Prefer an operator override, otherwise use this deployment's RPC gateway. */
function clientRobinhoodChainRpcUrl(): string {
  if (configuredClientRpcUrl) return configuredClientRpcUrl;
  return typeof window === "undefined" ? "" : new URL("/api/chain/rpc", window.location.origin).toString();
}

/** wallet_addEthereumChain parameters (§7.3). */
function addEthereumChainParams(chain: { id: number; name: string; rpcUrl: string; explorer: string }) {
  return [
    {
      chainId: `0x${chain.id.toString(16)}`,
      chainName: chain.name,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: [chain.rpcUrl],
      blockExplorerUrls: [chain.explorer],
    },
  ];
}

async function verifyWalletRpc(rpcUrl: string, expectedChainId: number): Promise<void> {
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    const payload: unknown = await response.json();
    const result = payload && typeof payload === "object" ? (payload as Record<string, unknown>)["result"] : undefined;
    const chainId = typeof result === "string" ? Number.parseInt(result, 16) : Number.NaN;
    if (!response.ok || chainId !== expectedChainId) throw new Error("unexpected RPC response");
  } catch {
    throw new WalletInteractionError(
      "Robinhood Chain onboarding is unavailable because the application RPC gateway failed its network check.",
    );
  }
}

/**
 * Ensure the wallet is on Robinhood Chain: add the network when absent,
 * then switch. Never redirects an unsupported wallet to Ethereum (§7.4).
 * The wallet is only ever told to use the application-owned RPC gateway —
 * never Robinhood's public RPC. The explicit public override is optional
 * because the current deployment's same-origin gateway is always preferred.
 */
export async function ensureRobinhoodChain(provider: Eip1193Provider): Promise<{ chainId: number }> {
  const chain = { ...ROBINHOOD_CHAIN, rpcUrl: clientRobinhoodChainRpcUrl() };
  const chainIdHex = `0x${chain.id.toString(16)}`;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainIdHex }] });
  } catch (error) {
    const code = providerErrorCode(error);
    if (code === 4902 || code === "4902") {
      if (!chain.rpcUrl) {
        throw new WalletInteractionError(
          "Robinhood Chain could not be added because the application RPC gateway is unavailable.",
        );
      }
      try {
        await verifyWalletRpc(chain.rpcUrl, chain.id);
        // Chain not present: add it via the application-owned RPC gateway (§7.4 step 1).
        await provider.request({ method: "wallet_addEthereumChain", params: addEthereumChainParams(chain) });
        await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainIdHex }] });
      } catch (onboardingError) {
        throw asWalletInteractionError(
          onboardingError,
          `Unable to add or switch to ${chain.name}. Check the wallet network settings and try again.`,
        );
      }
    } else {
      throw asWalletInteractionError(error, `Unable to switch the wallet to ${chain.name}.`);
    }
  }
  let current: unknown;
  try {
    current = await provider.request({ method: "eth_chainId" });
  } catch (error) {
    throw asWalletInteractionError(error, "Unable to confirm the wallet network.");
  }
  const chainId = typeof current === "string" ? Number.parseInt(current, 16) : Number.NaN;
  if (chainId !== chain.id) {
    throw new WalletInteractionError(`The wallet is not connected to ${chain.name} (${chain.id}).`);
  }
  return { chainId };
}

/** Validate and normalize the account returned by a Wagmi connector. */
export function normalizeWalletConnection(address: unknown, chainId: unknown): { address: string; chainId: number } {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    throw new WalletInteractionError("Wallet connection requires a secure HTTPS connection.");
  }
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new WalletInteractionError("The wallet did not provide a valid EVM address.");
  }
  if (typeof chainId !== "number" || !isSupportedWalletChain(chainId)) {
    throw new WalletInteractionError(supportedNetworkMessage(typeof chainId === "number" ? chainId : Number.NaN));
  }
  try {
    return { address: toChecksumEthereumAddress(address), chainId };
  } catch {
    throw new WalletInteractionError("The wallet did not provide a valid EVM address.");
  }
}

function utf8ToHex(value: string): string {
  return `0x${Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** personal_sign for SIWE (§7.3). */
export async function signPersonalMessage(
  provider: Eip1193Provider,
  address: string,
  message: string,
): Promise<string> {
  let signature: unknown;
  try {
    signature = await provider.request({
      method: "personal_sign",
      params: [utf8ToHex(message), address],
    });
  } catch (error) {
    if (isRejectedProviderRequest(error)) {
      throw new WalletInteractionError("Signature request cancelled.");
    }
    if (isPendingProviderRequest(error)) {
      throw new WalletInteractionError(
        "A wallet signature request is already open. Open your wallet, complete or dismiss the pending request, then try again.",
      );
    }
    const code = providerErrorCode(error);
    if (code === -32601 || code === "-32601" || code === 4200 || code === "4200") {
      throw new WalletInteractionError("This wallet does not support the required personal-sign method.");
    }
    throw new WalletInteractionError("Unable to request a wallet signature. Open the wallet extension and try again.");
  }
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    throw new WalletInteractionError("The wallet returned an invalid signature. Try the request again.");
  }
  return signature;
}

/**
 * Harmless browser-wallet popup check. The scoped nonce-bearing message is
 * verified locally, then both message and signature are discarded. It never
 * switches networks, creates an intent, submits a transaction, or spends gas.
 */
export async function requestWalletPopupTest(
  provider: Eip1193Provider,
  address: string,
): Promise<{ approvedAt: string }> {
  if (!window.isSecureContext) {
    throw new WalletInteractionError("Wallet testing requires a secure HTTPS connection.");
  }
  const issuedAt = new Date().toISOString();
  const checksummedAddress = getAddress(address);
  const message = [
    "Archer Wallet Connection Test",
    `Domain: ${window.location.host}`,
    `Address: ${checksummedAddress}`,
    `Timestamp: ${issuedAt}`,
    `Nonce: ${crypto.randomUUID()}`,
    "Purpose: Test wallet approval UI only",
    "This does not authorize a transaction or spend funds.",
  ].join("\n");
  const signature = await signPersonalMessage(provider, checksummedAddress, message);
  let valid: boolean;
  try {
    valid = await verifyMessage({
      address: checksummedAddress,
      message,
      signature: signature as Hex,
    });
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new WalletInteractionError("The returned signature did not match the connected wallet.");
  }
  return { approvedAt: new Date().toISOString() };
}

/** eth_signTypedData_v4 (§7.3, §11 TypedDataPlan). */
export async function signTypedDataV4(
  provider: Eip1193Provider,
  address: string,
  typedData: { domain: unknown; types: unknown; primaryType: string; message: unknown },
): Promise<Hex> {
  let signature: unknown;
  try {
    signature = await provider.request({
      method: "eth_signTypedData_v4",
      params: [address, JSON.stringify(typedData)],
    });
  } catch (error) {
    throw asWalletInteractionError(error, "The wallet could not sign this order.");
  }
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    throw new WalletInteractionError("The wallet returned an invalid typed-data signature.");
  }
  return signature as Hex;
}

/** eth_sendTransaction for external-wallet execution (§7.3). */
export async function sendTransaction(
  provider: Eip1193Provider,
  transaction: {
    from: Address;
    to: Address;
    value: bigint;
    data: Hex;
    gas?: bigint;
    maxFeePerGas?: bigint;
    maxPriorityFeePerGas?: bigint;
  },
): Promise<Hex> {
  let hash: unknown;
  try {
    hash = await provider.request({
      method: "eth_sendTransaction",
      params: [
        {
          from: getAddress(transaction.from),
          to: getAddress(transaction.to),
          value: `0x${transaction.value.toString(16)}`,
          data: transaction.data,
          ...(transaction.gas !== undefined ? { gas: `0x${transaction.gas.toString(16)}` } : {}),
          ...(transaction.maxFeePerGas !== undefined
            ? { maxFeePerGas: `0x${transaction.maxFeePerGas.toString(16)}` }
            : {}),
          ...(transaction.maxPriorityFeePerGas !== undefined
            ? { maxPriorityFeePerGas: `0x${transaction.maxPriorityFeePerGas.toString(16)}` }
            : {}),
        },
      ],
    });
  } catch (error) {
    throw asWalletInteractionError(error, "The wallet could not submit this transaction.");
  }
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    throw new WalletInteractionError("The wallet returned an invalid transaction hash.");
  }
  return hash as Hex;
}

export { getAddress };
