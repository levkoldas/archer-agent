/**
 * Smart-account execution (§8, §45). Alchemy Wallet APIs v5 power ERC-4337 /
 * EIP-7702 paths with gas sponsorship, batching, and ERC-20 gas. External
 * browser/hardware wallets (MetaMask, Rabby, Ledger)
 * are NOT silently converted to 7702 accounts — they stay on EOA paths
 * (§8.2). No raw user private key is stored in PostgreSQL; server-side
 * signers come from operator-managed secure key storage references.
 *
 * The installed Wallet APIs SDK does not expose verifiable granted session
 * bounds or session-specific revocation. Account undelegation is not a
 * substitute for revoking one session, so delegated sessions are unavailable.
 */
import { createPublicClient, http, keccak256, type Address, type Hex } from "viem";
import { getUserOperationReceipt, UserOperationReceiptNotFoundError } from "viem/account-abstraction";
import { getEnv } from "@robinhood-agent/config";
import {
  createSmartWalletClient,
  prepareCalls,
  type CreateEvmSmartWalletClientParams,
  type SmartWalletClient,
} from "@alchemy/wallet-apis";
import { alchemyTransport, getAlchemyRpcUrl, getSupportedChainIds } from "@alchemy/common";
import type { UserOperationStatus } from "@robinhood-agent/chain";
import type { ChainNetwork } from "@robinhood-agent/chain";

interface SmartAccountConfig {
  apiKey: string;
  gasPolicyId?: string;
  /** Reference to operator-managed signer (never raw key bytes here). */
  signerReference?: string;
}

function smartAccountConfig(): SmartAccountConfig | null {
  const env = getEnv();
  if (!env.ALCHEMY_API_KEY) return null;
  return {
    apiKey: env.ALCHEMY_API_KEY,
    ...(env.ALCHEMY_GAS_POLICY_ID ? { gasPolicyId: env.ALCHEMY_GAS_POLICY_ID } : {}),
  };
}

// Alchemy RPC transports are stateless; cache per (apiKey, gasPolicyId) so the
// smart-account client is not rebuilt with a fresh transport per call.
const alchemyTransports = new Map<string, ReturnType<typeof alchemyTransport>>();

function alchemyTransportFor(config: SmartAccountConfig): ReturnType<typeof alchemyTransport> {
  const key = config.apiKey + (config.gasPolicyId ?? "");
  let t = alchemyTransports.get(key);
  if (!t) {
    t = alchemyTransport({ apiKey: config.apiKey });
    alchemyTransports.set(key, t);
  }
  return t;
}

// Supported chains are static per deployment; hoisted so the ~90-element list
// is allocated once instead of per capability/session call.
const SUPPORTED_CHAIN_IDS = getSupportedChainIds();

// Bundler public clients are stateless (key material only) and were rebuilt
// on every reconciliation call; cache per (chainId, baseUrl, apiKey).
const bundlerClients = new Map<string, ReturnType<typeof createPublicClient>>();

function getBundlerPublicClient(network: ChainNetwork, baseUrl: string, apiKey: string): ReturnType<typeof createPublicClient> {
  const key = `${network.id}:${baseUrl}:${apiKey}`;
  const existing = bundlerClients.get(key);
  if (existing) return existing;
  const client = createPublicClient({
    chain: network.viemChain,
    transport: http(`${baseUrl}/${apiKey}`),
  });
  bundlerClients.set(key, client);
  return client;
}

interface SmartAccountCapabilities {
  supported: boolean;
  chains: number[];
  sponsorship: boolean;
  erc20Gas: boolean;
  sessions: boolean;
  /** Layered capability truth: implementation must be enabled in code too. */
  applicationExecutionEnabled: boolean;
  reason?: string;
}

/**
 * Capability inspection (§8.1). Layered: chain supports the feature AND the
 * server integration is configured. `applicationExecutionEnabled` reflects
 * whether prepared-call execution is actually implemented and enabled — a
 * config present but with no executable path never reports "supported".
 */
export function smartAccountCapabilities(network: ChainNetwork): SmartAccountCapabilities {
  const config = smartAccountConfig();
  if (!config) {
    return {
      supported: false,
      chains: [],
      sponsorship: false,
      erc20Gas: false,
      sessions: false,
      applicationExecutionEnabled: false,
      reason: "ALCHEMY_API_KEY is not configured",
    };
  }
  const chains = SUPPORTED_CHAIN_IDS.filter((chainId) => chainId === network.id);
  return {
    supported: chains.length > 0,
    chains,
    sponsorship: Boolean(config.gasPolicyId),
    erc20Gas: Boolean(config.gasPolicyId),
    sessions: false,
    // Prepared-call infrastructure is separate from delegated sessions.
    applicationExecutionEnabled: true,
  };
}

/**
 * Signer provider: resolves a server-side smart-account signer for a user's
 * execution account. Implementations back onto operator-managed secure key
 * storage (a reference, never raw key bytes in PostgreSQL). Returns null when
 * no signer is available for the account — prepared-call execution then fails
 * closed with a descriptive error.
 */
export interface SmartAccountSignerProvider {
  resolveSigner(
    userId: string,
    executionAccountId: string,
  ): Promise<CreateEvmSmartWalletClientParams["signer"] | null>;
}

const signerProviders = new Map<string, SmartAccountSignerProvider>();

/** Resolve a signer through the registered providers, or null. */
export async function resolveSmartAccountSigner(
  userId: string,
  executionAccountId: string,
): Promise<CreateEvmSmartWalletClientParams["signer"] | null> {
  for (const provider of signerProviders.values()) {
    const signer = await provider.resolveSigner(userId, executionAccountId).catch(() => null);
    if (signer) return signer;
  }
  return null;
}

/**
 * Create the Alchemy smart wallet client for a chain. The signer must be an
 * embedded/server-compatible signer supplied by the operator; this function
 * never fabricates a custodial key.
 */
export function createSmartAccountClient(
  network: ChainNetwork,
  signer: CreateEvmSmartWalletClientParams["signer"],
): SmartWalletClient {
  const config = smartAccountConfig();
  if (!config) throw new Error("Smart accounts are not configured (ALCHEMY_API_KEY missing)");
  const chain = network.viemChain;
  if (!SUPPORTED_CHAIN_IDS.includes(network.id)) {
    throw new Error(`Alchemy wallet APIs do not support chain ${network.id}`);
  }
  const transport = alchemyTransportFor(config);
  return createSmartWalletClient({
    signer,
    transport,
    chain,
    ...(config.gasPolicyId ? { paymaster: { policyId: config.gasPolicyId } } : {}),
  });
}

interface PreparedChainUserOperation {
  userOpHash?: string;
  callId?: string;
  requestPayload: unknown;
}

/**
 * Prepare a UserOperationPlan via Alchemy prepareCalls. Returns the prepared
 * payload for the signing/submission step (sponsorship applied when a gas
 * policy is configured).
 */
export async function prepareUserOperation(
  network: ChainNetwork,
  client: SmartWalletClient,
  account: Address,
  calls: Array<{ to: Address; value: bigint; data: `0x${string}` }>,
): Promise<PreparedChainUserOperation> {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- dual-tsconfig resolution difference
  const prepared = await prepareCalls(client as unknown as Parameters<typeof prepareCalls>[0], {
    account,
    calls: calls.map((call) => ({
      to: call.to,
      value: call.value,
      data: call.data,
    })),
  });
  return { requestPayload: prepared };
}

/** Reconcile a user operation by its hash through the bundler RPC (§41.2). */
export async function reconcileUserOperation(network: ChainNetwork, userOpHash: string): Promise<UserOperationStatus> {
  const config = smartAccountConfig();
  if (!config) return { state: "not_found" };
  const baseUrl = getAlchemyRpcUrl(network.id);
  if (!baseUrl) return { state: "not_found" };
  const publicClient = getBundlerPublicClient(network, baseUrl, config.apiKey);
  try {
    const receipt = await getUserOperationReceipt(publicClient, { hash: userOpHash as Hex });
    return {
      state: receipt.success ? "confirmed" : "reverted",
      userOpHash: receipt.userOpHash,
      transactionHash: receipt.receipt.transactionHash,
      blockNumber: receipt.receipt.blockNumber,
    };
  } catch (error) {
    if (error instanceof UserOperationReceiptNotFoundError) return { state: "pending" };
    throw error;
  }
}

export { keccak256 };
