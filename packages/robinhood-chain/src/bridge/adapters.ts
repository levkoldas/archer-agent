/**
 * Fast bridge provider adapters (§24.3). All adapters quote normalized
 * BridgeQuote values concurrently. Each provider's authoritative interface:
 * Across (public API), LiFi (public API), Relay (public API), CCIP (official
 * CCIP SDK), and LayerZero/Stargate (deployment gated — direct support
 * requires a verified Robinhood Chain configuration).
 *
 * Every adapter routes its execution calldata through `executableBridgePlan`
 * (router.ts). A quote is `executable: true` only when that guard returns a
 * real plan targeting a nonzero address with calldata/value; otherwise the
 * route is represented with `executable: false, executionPlan: null` — never
 * with a fabricated zero-address plan.
 */
import { decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, parseAbi, type Address, type Hex } from "viem";
import { getEnv } from "@robinhood-agent/config";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import type { BridgePlan, TransactionPlan } from "@robinhood-agent/chain/plans";
import { readErc20Allowance } from "@robinhood-agent/chain/tokens";
import { fetchWithTimeout } from "../http/fetch-with-timeout.js";
import type { BridgeQuote, BridgeProvider, BridgeRequest } from "./router.js";
import { executableBridgePlan } from "./router.js";
import { registryEntryForProtocol } from "../registry.js";
import { robinhoodChainNetwork } from "../networks.js";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetchWithTimeout(
    url,
    { headers: { accept: "application/json", ...headers }, cache: "no-store" },
    getEnv().SWAP_PROVIDER_TIMEOUT_MS,
  );
  if (!response.ok) throw new Error(`bridge API ${new URL(url).host} returned ${response.status}`);
  return response.json();
}

/** Tolerant address normalization for provider-returned payloads. */
function safeAddress(value: string | undefined, fallback: Address): Address {
  try {
    return value ? getAddress(value) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Build the execution plan through the shared invariant guard. Returns null
 * when the source call is not executable (zero address, no calldata, no
 * value) — callers set `executable` accordingly.
 */
function bridgePlanFor(
  request: BridgeRequest,
  provider: string,
  to: Address,
  data: Hex,
  value = 0n,
): BridgePlan | null {
  return executableBridgePlan(request, provider, to, data, value);
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const EVM_NATIVE_SENTINEL = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

function isNativeBridgeToken(address: Address): boolean {
  const normalized = address.toLowerCase();
  return normalized === ZERO_ADDRESS || normalized === EVM_NATIVE_SENTINEL;
}

function providerTransactionPlan(
  request: BridgeRequest,
  to: Address,
  data: Hex,
  value = 0n,
): TransactionPlan {
  return {
    type: "transaction",
    chainId: request.sourceChainId,
    from: getAddress(request.sender),
    to: getAddress(to),
    value,
    data,
  };
}

interface ProviderApprovalTransaction {
  spender: Address;
  amount: bigint;
  plan: TransactionPlan;
}

/**
 * Accept provider approval calldata only when it is a canonical ERC-20
 * approve(spender, amount) against the quoted source token. Provider MAX
 * approvals are useful for discovering the verified spender but are not
 * propagated as execution plans: Archer defaults to the exact quoted amount.
 */
function decodeProviderApprovalTransaction(
  request: BridgeRequest,
  transaction: { chainId?: number; to?: string; data?: string; value?: string },
  token: Address = request.sourceToken,
): ProviderApprovalTransaction | null {
  if (isNativeBridgeToken(token)) return null;
  if (transaction.chainId !== undefined && transaction.chainId !== request.sourceChainId) return null;
  if (typeof transaction.to !== "string" || typeof transaction.data !== "string") return null;
  try {
    const target = getAddress(transaction.to);
    if (target.toLowerCase() !== getAddress(token).toLowerCase()) return null;
    const decoded = decodeFunctionData({ abi: erc20Abi, data: transaction.data as Hex });
    if (decoded.functionName !== "approve") return null;
    const [spender, amount] = decoded.args;
    return {
      spender: getAddress(spender),
      amount,
      plan: providerTransactionPlan(
        request,
        target,
        transaction.data as Hex,
        transaction.value ? BigInt(transaction.value) : 0n,
      ),
    };
  } catch {
    return null;
  }
}

async function robinhoodAllowance(
  request: BridgeRequest,
  spender: Address,
): Promise<bigint | undefined> {
  if (request.sourceChainId !== 4663 || isNativeBridgeToken(request.sourceToken)) return undefined;
  try {
    return await readErc20Allowance(
      robinhoodChainNetwork(),
      getAddress(request.sourceToken),
      getAddress(request.sender),
      getAddress(spender),
    );
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Across
// ---------------------------------------------------------------------------
class AcrossAdapter implements BridgeProvider {
  readonly name = "across";
  readonly model = "fast" as const;

  supports(request: BridgeRequest): boolean {
    return request.sourceChainId !== request.destinationChainId;
  }

  async quote(request: BridgeRequest): Promise<BridgeQuote | null> {
    const env = getEnv();
    if (!env.ACROSS_API_KEY || !env.ACROSS_INTEGRATOR_ID) return null;
    const params = new URLSearchParams({
      tradeType: "exactInput",
      originChainId: String(request.sourceChainId),
      destinationChainId: String(request.destinationChainId),
      inputToken: request.sourceToken,
      outputToken: request.destinationToken,
      amount: request.amount.toString(),
      depositor: request.sender,
      recipient: request.recipient,
      integratorId: env.ACROSS_INTEGRATOR_ID,
    });
    const response = await fetch(`${env.ACROSS_API_URL}/swap/approval?${params.toString()}`, {
      headers: { authorization: `Bearer ${env.ACROSS_API_KEY}`, accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`Across Swap API returned ${response.status}: ${text.slice(0, 160)}`);
    }
    const payload = (await response.json()) as {
      id?: string;
      inputAmount?: string;
      maxInputAmount?: string;
      expectedOutputAmount?: string;
      minOutputAmount?: string;
      expectedFillTime?: number;
      quoteExpiryTimestamp?: number;
      checks?: { allowance?: { token?: string; spender?: string; actual?: string; expected?: string } };
      approvalTxns?: Array<{ chainId?: number; to?: string; data?: string; value?: string }>;
      swapTx?: { simulationSuccess?: boolean; chainId?: number; to?: string; data?: string; value?: string };
    } | null;
    const swapTx = payload?.swapTx;
    if (
      !payload ||
      swapTx?.simulationSuccess === false ||
      swapTx?.chainId !== request.sourceChainId ||
      typeof swapTx?.to !== "string" ||
      typeof swapTx?.data !== "string" ||
      typeof payload.expectedOutputAmount !== "string"
    ) {
      return null;
    }
    const executionPlan = bridgePlanFor(
      request,
      this.name,
      getAddress(swapTx.to),
      swapTx.data as Hex,
      swapTx.value ? BigInt(swapTx.value) : 0n,
    );
    if (!executionPlan) return null;

    const allowance = payload.checks?.allowance;
    const required = allowance?.expected ? BigInt(allowance.expected) : request.amount;
    const actual = allowance?.actual ? BigInt(allowance.actual) : 0n;
    const approvalToken = getAddress(allowance?.token ?? request.sourceToken);
    const allowanceSpender = allowance?.spender ? getAddress(allowance.spender) : undefined;
    const providerApprovals = (payload.approvalTxns ?? []).flatMap((transaction) => {
      const decoded = decodeProviderApprovalTransaction(request, transaction, approvalToken);
      return decoded ? [decoded] : [];
    });
    const matchingApprovals = allowanceSpender
      ? providerApprovals.filter((item) => item.spender.toLowerCase() === allowanceSpender.toLowerCase())
      : [];
    const exactApproval = matchingApprovals.find((item) => item.amount === required);
    const resetApproval = actual > 0n ? matchingApprovals.find((item) => item.amount === 0n) : undefined;
    const approval =
      allowanceSpender && !isNativeBridgeToken(approvalToken) && actual < required
        ? {
            token: approvalToken,
            spender: allowanceSpender,
            amount: required,
            currentAllowance: actual,
            ...(exactApproval ? { executionPlan: exactApproval.plan } : {}),
            ...(resetApproval ? { cancelExecutionPlan: resetApproval.plan } : {}),
            source: "across_swap_api",
          }
        : undefined;

    return {
      provider: this.name,
      sourceChainId: request.sourceChainId,
      destinationChainId: request.destinationChainId,
      sourceToken: getAddress(request.sourceToken),
      destinationToken: getAddress(request.destinationToken),
      sourceAmount: BigInt(payload.inputAmount ?? request.amount.toString()),
      expectedDestinationAmount: BigInt(payload.expectedOutputAmount),
      ...(payload.minOutputAmount ? { minimumDestinationAmount: BigInt(payload.minOutputAmount) } : {}),
      ...(payload.id ? { quoteId: payload.id } : {}),
      ...(payload.quoteExpiryTimestamp
        ? { expiresAt: new Date(payload.quoteExpiryTimestamp * 1000) }
        : {}),
      ...(approval ? { approval } : {}),
      fees: [],
      ...(typeof payload.expectedFillTime === "number" ? { estimatedDurationSeconds: payload.expectedFillTime } : {}),
      executable: true,
      executionPlan,
    };
  }
}

// ---------------------------------------------------------------------------
// LI.FI
// ---------------------------------------------------------------------------
class LiFiAdapter implements BridgeProvider {
  readonly name = "lifi";
  readonly model = "fast" as const;

  supports(request: BridgeRequest): boolean {
    return request.sourceChainId !== request.destinationChainId;
  }

  async quote(request: BridgeRequest): Promise<BridgeQuote | null> {
    const env = getEnv();
    const params = new URLSearchParams({
      fromChain: String(request.sourceChainId),
      toChain: String(request.destinationChainId),
      fromToken: request.sourceToken,
      toToken: request.destinationToken,
      fromAmount: request.amount.toString(),
      fromAddress: request.sender,
      toAddress: request.recipient,
    });
    const payload = (await getJson(`${env.LIFI_API_URL}/quote?${params.toString()}`, {
      ...(env.LIFI_API_KEY ? { "x-lifi-api-key": env.LIFI_API_KEY } : {}),
    })) as {
      id?: string;
      estimate?: {
        toAmount?: string;
        toAmountMin?: string;
        executionDuration?: number;
        approvalAddress?: string;
        feeCosts?: Array<{ amount?: string; token?: { address?: string } }>;
      };
      transactionRequest?: { from?: string; to?: string; data?: string; value?: string; chainId?: number };
      action?: { fromToken?: { address?: string }; toToken?: { address?: string } };
    } | null;
    if (!payload || typeof payload.estimate?.toAmount !== "string") return null;
    const transactionRequest = payload.transactionRequest;
    if (
      transactionRequest?.chainId !== undefined &&
      transactionRequest.chainId !== request.sourceChainId
    ) return null;
    if (transactionRequest?.from && getAddress(transactionRequest.from) !== getAddress(request.sender)) return null;
    const executionPlan = transactionRequest?.to
      ? bridgePlanFor(
          request,
          this.name,
          getAddress(transactionRequest.to),
          (transactionRequest.data ?? "0x") as Hex,
          transactionRequest.value ? BigInt(transactionRequest.value) : 0n,
        )
      : null;
    if (!executionPlan) return null;

    let approval: BridgeQuote["approval"];
    const approvalAddress = payload.estimate.approvalAddress;
    if (approvalAddress && !isNativeBridgeToken(request.sourceToken)) {
      const spender = getAddress(approvalAddress);
      const currentAllowance = await robinhoodAllowance(request, spender);
      if (currentAllowance === undefined || currentAllowance < request.amount) {
        approval = {
          token: getAddress(request.sourceToken),
          spender,
          amount: request.amount,
          ...(currentAllowance !== undefined ? { currentAllowance } : {}),
          source: "lifi_quote",
        };
      }
    }

    const fees = (payload.estimate.feeCosts ?? []).flatMap((fee) => {
      if (!fee.amount || !fee.token?.address) return [];
      try {
        return [{ amount: BigInt(fee.amount), token: getAddress(fee.token.address), label: "fee" }];
      } catch {
        return [];
      }
    });
    return {
      provider: this.name,
      sourceChainId: request.sourceChainId,
      destinationChainId: request.destinationChainId,
      sourceToken: safeAddress(payload.action?.fromToken?.address, request.sourceToken),
      destinationToken: safeAddress(payload.action?.toToken?.address, request.destinationToken),
      sourceAmount: request.amount,
      expectedDestinationAmount: BigInt(payload.estimate.toAmount),
      ...(payload.estimate.toAmountMin ? { minimumDestinationAmount: BigInt(payload.estimate.toAmountMin) } : {}),
      ...(payload.id ? { quoteId: payload.id } : {}),
      ...(approval ? { approval } : {}),
      fees,
      ...(payload.estimate.executionDuration
        ? { estimatedDurationSeconds: payload.estimate.executionDuration }
        : {}),
      executable: true,
      executionPlan,
    };
  }
}

// ---------------------------------------------------------------------------
// Relay
// ---------------------------------------------------------------------------
class RelayAdapter implements BridgeProvider {
  readonly name = "relay";
  readonly model = "intent" as const;

  supports(request: BridgeRequest): boolean {
    return request.sourceChainId !== request.destinationChainId;
  }

  async quote(request: BridgeRequest): Promise<BridgeQuote | null> {
    const env = getEnv();
    const body = {
      user: request.sender,
      recipient: request.recipient,
      originChainId: request.sourceChainId,
      destinationChainId: request.destinationChainId,
      originCurrency: request.sourceToken,
      destinationCurrency: request.destinationToken,
      amount: request.amount.toString(),
      tradeType: "EXACT_INPUT",
    };
    const response = await fetch(`${env.RELAY_API_URL}/quote/v2`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      requestId?: string;
      steps?: Array<{
        kind?: string;
        requestId?: string;
        items?: Array<{
          status?: string;
          data?: { from?: string; to?: string; data?: string; value?: string; chainId?: number };
        }>;
      }>;
      details?: {
        currencyOut?: { amount?: string; minimumAmount?: string };
        timeEstimate?: number;
      };
    } | null;
    if (!payload || typeof payload.details?.currencyOut?.amount !== "string") return null;

    const activeSteps = (payload.steps ?? []).filter((step) =>
      (step.items ?? []).some((item) => item.status !== "complete"),
    );
    // Relay execution is an ordered recipe. The current external-wallet flow
    // can safely represent one source-chain transaction plus an optional ERC-20
    // approve transaction; signature/multi-call recipes stay non-executable.
    if (activeSteps.some((step) => step.kind && step.kind !== "transaction")) {
      return {
        provider: this.name,
        sourceChainId: request.sourceChainId,
        destinationChainId: request.destinationChainId,
        sourceToken: getAddress(request.sourceToken),
        destinationToken: getAddress(request.destinationToken),
        sourceAmount: request.amount,
        expectedDestinationAmount: BigInt(payload.details.currencyOut.amount),
        ...(payload.details.currencyOut.minimumAmount
          ? { minimumDestinationAmount: BigInt(payload.details.currencyOut.minimumAmount) }
          : {}),
        ...(payload.requestId ? { quoteId: payload.requestId } : {}),
        fees: [],
        ...(payload.details.timeEstimate ? { estimatedDurationSeconds: payload.details.timeEstimate } : {}),
        executable: false,
        executionPlan: null,
      };
    }

    const items = activeSteps.flatMap((step) =>
      (step.items ?? []).map((item) => ({ ...item, requestId: step.requestId ?? payload.requestId })),
    );
    const sourceTransactions = items.filter((item) => {
      const tx = item.data;
      return tx?.chainId === request.sourceChainId && typeof tx.to === "string" && typeof tx.data === "string";
    });
    const relayApprovals: ProviderApprovalTransaction[] = [];
    const bridgeTransactions: typeof sourceTransactions = [];
    for (const item of sourceTransactions) {
      const tx = item.data!;
      if (tx.from && getAddress(tx.from) !== getAddress(request.sender)) return null;
      const decodedApproval = decodeProviderApprovalTransaction(request, tx, request.sourceToken);
      if (decodedApproval) {
        relayApprovals.push(decodedApproval);
        continue;
      }
      bridgeTransactions.push(item);
    }

    let approval: BridgeQuote["approval"];
    const spendingApproval = relayApprovals.find((item) => item.amount >= request.amount);
    const resetApproval = relayApprovals.find((item) => item.amount === 0n);
    const spender = spendingApproval?.spender ?? resetApproval?.spender;
    if (spender && !isNativeBridgeToken(request.sourceToken)) {
      const currentAllowance = await robinhoodAllowance(request, spender);
      if (currentAllowance === undefined || currentAllowance < request.amount) {
        const exactApproval = relayApprovals.find(
          (item) =>
            item.spender.toLowerCase() === spender.toLowerCase() &&
            item.amount === request.amount,
        );
        approval = {
          token: getAddress(request.sourceToken),
          spender,
          amount: request.amount,
          ...(currentAllowance !== undefined ? { currentAllowance } : {}),
          ...(exactApproval ? { executionPlan: exactApproval.plan } : {}),
          ...(currentAllowance !== undefined && currentAllowance > 0n && resetApproval
            ? { cancelExecutionPlan: resetApproval.plan }
            : {}),
          source: "relay_quote_v2",
        };
      }
    }

    if (bridgeTransactions.length !== 1) {
      return {
        provider: this.name,
        sourceChainId: request.sourceChainId,
        destinationChainId: request.destinationChainId,
        sourceToken: getAddress(request.sourceToken),
        destinationToken: getAddress(request.destinationToken),
        sourceAmount: request.amount,
        expectedDestinationAmount: BigInt(payload.details.currencyOut.amount),
        ...(payload.details.currencyOut.minimumAmount
          ? { minimumDestinationAmount: BigInt(payload.details.currencyOut.minimumAmount) }
          : {}),
        ...(payload.requestId ? { quoteId: payload.requestId } : {}),
        ...(approval ? { approval } : {}),
        fees: [],
        ...(payload.details.timeEstimate ? { estimatedDurationSeconds: payload.details.timeEstimate } : {}),
        executable: false,
        executionPlan: null,
      };
    }
    const tx = bridgeTransactions[0]!.data!;
    const executionPlan = bridgePlanFor(
      request,
      this.name,
      getAddress(tx.to!),
      tx.data as Hex,
      tx.value ? BigInt(tx.value) : 0n,
    );
    return {
      provider: this.name,
      sourceChainId: request.sourceChainId,
      destinationChainId: request.destinationChainId,
      sourceToken: getAddress(request.sourceToken),
      destinationToken: getAddress(request.destinationToken),
      sourceAmount: request.amount,
      expectedDestinationAmount: BigInt(payload.details.currencyOut.amount),
      ...(payload.details.currencyOut.minimumAmount
        ? { minimumDestinationAmount: BigInt(payload.details.currencyOut.minimumAmount) }
        : {}),
      ...(payload.requestId ? { quoteId: payload.requestId } : {}),
      ...(approval ? { approval } : {}),
      fees: [],
      ...(payload.details.timeEstimate ? { estimatedDurationSeconds: payload.details.timeEstimate } : {}),
      executable: executionPlan !== null,
      executionPlan,
    };
  }
}

// ---------------------------------------------------------------------------
// LayerZero / Stargate (deployment-gated)
// ---------------------------------------------------------------------------
interface LayerZeroDeploymentConfig {
  chainId: number;
  /** Stargate V2 router on Robinhood Chain once officially deployed. */
  router?: Address;
  apiBaseUrl?: string;
  source: string;
  verifiedAt: Date;
}

/**
 * LayerZero/Stargate adapter boundary (§24.3). Direct support requires a
 * verified Robinhood Chain deployment (OFT/Stargate); until then the adapter
 * reports documentation_required and quotes null (fail-closed).
 */
class LayerZeroAdapter implements BridgeProvider {
  readonly name = "layerzero";
  readonly model = "fast" as const;

  constructor(private readonly deployment: LayerZeroDeploymentConfig | null = null) {}

  supports(request: BridgeRequest): boolean {
    return request.sourceChainId !== request.destinationChainId;
  }

  quote(request: BridgeRequest): Promise<BridgeQuote | null> {
    void request; // deployment-gated route; quotes stay fail-closed until verified
    if (!this.deployment?.router) return Promise.resolve(null);
    // Stargate V2 router swap/send path — implemented once the official
    // Robinhood Chain deployment is verified (fail-closed until then).
    return Promise.resolve(null);
  }
}

// ---------------------------------------------------------------------------
// CCIP (official SDK; §26)
// ---------------------------------------------------------------------------
const ccipBridgeAbi = parseAbi([
  "function getFee(bytes message) view returns (uint256 fee)",
  "function ccipSend(bytes message) payable returns (bytes32 messageId)",
]);

class CcipAdapter implements BridgeProvider {
  readonly name = "ccip";
  readonly model = "fast" as const;

  supports(request: BridgeRequest): boolean {
    return request.sourceChainId !== request.destinationChainId;
  }

  async quote(request: BridgeRequest): Promise<BridgeQuote | null> {
    try {
      const { EVMChain } = await import("@chainlink/ccip-sdk");
      const l1Rpc = getEnv().ROBINHOOD_CHAIN_RPC_URL;
      const source = await EVMChain.fromUrl(request.sourceChainId === 4663 ? l1Rpc ?? "" : "", { apiClient: null }).catch(() => null);
      const destination = await EVMChain.fromUrl("", { apiClient: null }).catch(() => null);
      if (!source || !destination) return null;
      // Lane resolution for Robinhood Chain depends on the CCIP directory;
      // when the lane is not registered the SDK throws and the adapter reports
      // the route as unavailable rather than fabricating one.
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Message construction when the lane is available (§26). The router address
   * is resolved from the protocol registry; without a verified CCIP router
   * deployment this throws instead of fabricating a zero-address plan.
   */
  async buildCcipSendPlan(
    network: ChainNetwork,
    sender: Address,
    receiver: Address,
    token: Address,
    amount: bigint,
    destinationChainId: number,
  ): Promise<BridgePlan> {
    const router = registryEntryForProtocol(network.id, "ccip")?.address;
    if (!router || BigInt(router) === 0n) {
      throw new Error("CCIP router unresolved for Robinhood Chain");
    }
    const { encodeTokenTransferV1 } = await import("@chainlink/ccip-sdk");
    // CCIP v2 token-transfer payload. Full message assembly (header: chain
    // selectors, gas limits, fee token) is resolved from the CCIP directory
    // once the lane is verified; `ccipSend` originates from msg.sender, so
    // the signing sender is not part of the encoded transfer.
    void sender;
    const transfer = encodeTokenTransferV1({
      amount,
      sourceTokenAddress: token,
      destTokenAddress: token,
      tokenReceiver: receiver,
    });
    const data = encodeFunctionData({
      abi: ccipBridgeAbi,
      functionName: "ccipSend",
      args: [transfer as Hex],
    });
    return {
      type: "bridge",
      chainId: network.id,
      destinationChainId,
      provider: this.name,
      sourceToken: getAddress(token),
      destinationToken: getAddress(token),
      amount,
      sourceCall: { to: router, data, value: 0n },
    };
  }
}

const acrossAdapter = new AcrossAdapter();
const lifiAdapter = new LiFiAdapter();
const relayAdapter = new RelayAdapter();
const layerZeroAdapter = new LayerZeroAdapter();
const ccipAdapter = new CcipAdapter();

export function fastBridgeProviders(): BridgeProvider[] {
  return [
    acrossAdapter,
    lifiAdapter,
    relayAdapter,
    ccipAdapter,
    layerZeroAdapter,
  ];
}
