/**
 * Morpho Blue adapter (§27). Discovery and analytics use the Morpho API.
 * Position reads and transaction plans use the SDK's registered contracts and
 * verify the relevant state onchain.
 */
import { createPublicClient, encodeFunctionData, http, zeroAddress, type Address, type PublicClient } from "viem";
import { getChainAddresses, MarketParams, type AccrualPosition, type Market } from "@morpho-org/blue-sdk";
import {
  isRequirementApproval,
  morphoViemExtension,
  validateBlueMarketDeadShares,
  validatePositionHealth,
  validatePositionHealthAfterWithdraw,
  validateWithdrawAmount,
  validateWithdrawShares,
  type ActionRequirement,
  type MorphoClientType,
} from "@morpho-org/morpho-sdk";
import type { ChainNetwork, TransactionPlan } from "@robinhood-agent/chain";
import { blueAbi } from "@morpho-org/morpho-sdk/abis";
import { CHAIN_ACTION_APPROVAL_TTL_SECONDS } from "@robinhood-agent/config";

interface MorphoReadClient {
  client: PublicClient & { morpho: MorphoClientType };
}

const morphoClients = new Map<string, MorphoReadClient>();

/** Extended viem public client exposing the morpho namespace (§27). Clients
 * are cached by the FULL RPC configuration (never chain id alone) so a client
 * built for a metadata-only network can never collide with the configured
 * network of the same chain id. */
function getMorphoClient(network: ChainNetwork): MorphoReadClient {
  const key = [
    network.id,
    network.rpcUrls.primary ?? "",
    network.rpcUrls.publicFallback ?? "",
  ].join("|");
  const existing = morphoClients.get(key);
  if (existing) return existing;
  const base = createPublicClient({
    chain: network.viemChain,
    // JSON-RPC batching collapses concurrent morpho/readContract reads into
    // one POST per window instead of one round trip per call.
    transport: http(network.rpcUrls.primary || network.rpcUrls.publicFallback || "", {
      batch: { batchSize: 100, wait: 16 },
    }),
  });
  const client = base.extend(morphoViemExtension({ supportSignature: false })) as PublicClient & {
    morpho: MorphoClientType;
  };
  const created = { client };
  morphoClients.set(key, created);
  return created;
}

/**
 * Build canonical MarketParams and verify that discovery's id describes the
 * same market as the supplied tuple before using it for an onchain operation.
 */
export function marketParamsFromSummary(summary: Pick<MorphoApiMarketSummary, "id" | "loanToken" | "collateralToken" | "oracle" | "irm" | "lltv">): MarketParams {
  const params = new MarketParams(summary);
  if (params.id.toLowerCase() !== summary.id.toLowerCase()) {
    throw new Error("Morpho discovery market id does not match its parameters");
  }
  return params;
}

interface MorphoMarketState {
  id: `0x${string}`;
  params: MarketParams;
  data: Market;
}

export async function readMarketState(network: ChainNetwork, params: MarketParams): Promise<MorphoMarketState> {
  const { client } = getMorphoClient(network);
  const blue = client.morpho.blue(params, network.id);
  const data = await blue.getMarketData();
  return { id: data.id, params: data.params, data };
}

interface MorphoPositionState {
  id: `0x${string}`;
  params: MarketParams;
  position: AccrualPosition;
}

export async function readPositionState(
  network: ChainNetwork,
  params: MarketParams,
  user: Address,
): Promise<MorphoPositionState> {
  const { client } = getMorphoClient(network);
  const blue = client.morpho.blue(params, network.id);
  const data = await blue.getPositionData(user);
  return { id: data.marketId, params: data.market.params, position: data };
}

type MorphoActionKind =
  | "supply"
  | "withdraw"
  | "supply_collateral"
  | "withdraw_collateral"
  | "borrow"
  | "repay";

interface MorphoPlanResult {
  plan: TransactionPlan;
  kind: MorphoActionKind;
  /** Classic ERC-20 approvals the execution layer must satisfy, in SDK order. */
  requirements: Array<{ token: Address; spender: Address; amount: bigint }>;
  /** Onchain deadline for a BlueBundlesV1 transaction. */
  expiresAt?: Date;
  /** This adapter does not collect permit or operator signatures. */
  signaturePathAvailable: false;
}

function resolveApprovalRequirements(requirements: readonly ActionRequirement[]): MorphoPlanResult["requirements"] {
  return requirements.map((requirement) => {
    if (!isRequirementApproval(requirement)) throw new Error("Unsupported Morpho action prerequisite");
    return {
      token: requirement.to,
      spender: requirement.action.args.spender,
      amount: requirement.action.args.amount,
    };
  });
}

/** Build an unsigned exact-amount or exact-share Blue market action plan. */
export async function buildMorphoBluePlan(
  network: ChainNetwork,
  params: MarketParams,
  user: Address,
  action: MorphoActionKind,
  args: { amount?: bigint; shares?: bigint; maxSlippageBps?: never },
): Promise<MorphoPlanResult> {
  // The current Blue routes do not take a share-price limit. Do not silently
  // drop an explicit limit supplied by an older or untyped caller.
  if (args.maxSlippageBps !== undefined) throw new Error("Morpho Blue no longer supports a slippage limit");
  const amount = args.amount ?? 0n;
  const shares = args.shares ?? 0n;
  if (amount < 0n || shares < 0n || (amount === 0n) === (shares === 0n)) {
    throw new Error("Specify exactly one positive Morpho asset amount or share amount");
  }
  if (shares !== 0n && action !== "withdraw") throw new Error("Only Morpho withdrawals accept shares");

  const { client } = getMorphoClient(network);
  const blue = client.morpho.blue(params, network.id);
  let call: Pick<TransactionPlan, "to" | "data" | "value">;
  let expiresAt: Date | undefined;
  let requirements: MorphoPlanResult["requirements"] = [];

  if (action === "withdraw" || action === "borrow" || action === "withdraw_collateral") {
    // BlueBundlesV1 would need operator permission to act on this position.
    // Calling the registered Blue contract as the owner needs no such grant.
    const positionData = await blue.getPositionData(user);
    const marketParams = positionData.market.params;
    const to = getChainAddresses(network.id).blue;
    const { id: marketId, lltv } = marketParams;
    switch (action) {
      case "withdraw":
        if (shares > 0n) validateWithdrawShares({ positionData, withdrawShares: shares, marketId });
        else validateWithdrawAmount({ positionData, withdrawAssets: amount, marketId });
        call = {
          to,
          value: 0n,
          data: encodeFunctionData({ abi: blueAbi, functionName: "withdraw", args: [marketParams, amount, shares, user, user] }),
        };
        break;
      case "borrow":
        validatePositionHealth({ positionData, additionalCollateral: 0n, borrowAmount: amount, marketId, lltv });
        call = {
          to,
          value: 0n,
          data: encodeFunctionData({ abi: blueAbi, functionName: "borrow", args: [marketParams, amount, 0n, user, user] }),
        };
        break;
      case "withdraw_collateral":
        validatePositionHealthAfterWithdraw({ positionData, withdrawAmount: amount, marketId, lltv });
        call = {
          to,
          value: 0n,
          data: encodeFunctionData({ abi: blueAbi, functionName: "withdrawCollateral", args: [marketParams, amount, user, user] }),
        };
        break;
    }
  } else {
    const now = (await client.getBlock()).timestamp;
    const deadline = now + BigInt(CHAIN_ACTION_APPROVAL_TTL_SECONDS);
    const context = { userAddress: user, now, deadline };
    let builder;
    switch (action) {
      case "supply": {
        const marketData = await blue.getMarketData();
        validateBlueMarketDeadShares(marketData);
        if (marketData.toSupplyShares(amount, "Down") === 0n) {
          throw new Error("Morpho supply amount is too small to mint shares");
        }
        builder = blue.supply({ ...context, marketData, assets: amount });
        break;
      }
      case "supply_collateral":
        builder = blue.supplyCollateral({ ...context, collateralAssets: amount });
        break;
      case "repay":
        builder = blue.repay({ ...context, positionData: await blue.getPositionData(user), repayAssets: amount });
        break;
    }
    requirements = resolveApprovalRequirements(await builder.getRequirements());
    call = builder.buildTx();
    expiresAt = new Date(Number(deadline) * 1000);
  }

  return {
    plan: {
      type: "transaction",
      chainId: network.id,
      from: user,
      to: call.to,
      value: call.value,
      data: call.data,
    },
    kind: action,
    requirements,
    ...(expiresAt ? { expiresAt } : {}),
    signaturePathAvailable: false,
  };
}

// ---------------------------------------------------------------------------
// Morpho API discovery (no SLA — analytics only; §27.3)
// ---------------------------------------------------------------------------
interface MorphoApiMarketSummary {
  id: string;
  loanToken: Address;
  collateralToken: Address;
  oracle: Address;
  irm: Address;
  lltv: bigint;
  supplyApy?: number;
  borrowApy?: number;
  utilization?: number;
}

const MORPHO_API_URL = "https://blue-api.morpho.org/graphql";

// Discovery/analytics responses are slow-changing; memoize per chain for 60s
// and single-flight concurrent calls so hot paths share one fetch.
const apiCache = new Map<number, { at: number; value: MorphoApiMarketSummary[] }>();
const inFlightMarkets = new Map<number, Promise<MorphoApiMarketSummary[]>>();
const API_TTL_MS = 60_000;

/** Raw Morpho API discovery fetch (no SLA — analytics only; §27.3). */
async function fetchMorphoMarkets(chainId: number): Promise<MorphoApiMarketSummary[]> {
  const query = `
    query ($chainId: Int!) {
      markets(where: { chainId_in: [$chainId] }, first: 50) {
        items {
          marketId
          loanToken: loanAsset { address }
          collateralToken: collateralAsset { address }
          oracle { address }
          irm: irmAddress
          lltv
          state { supplyApy borrowApy utilization }
        }
      }
    }`;
  const response = await fetch(MORPHO_API_URL, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { chainId } }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Morpho discovery returned ${response.status}`);
  const payload = (await response.json()) as {
    data?: { markets?: { items?: Array<{
      marketId: string;
      loanToken: { address: Address };
      collateralToken: { address: Address } | null;
      oracle: { address: Address } | null;
      irm: Address;
      lltv: string;
      state: { supplyApy: number; borrowApy: number; utilization: number } | null;
    }> } };
  };
  if (!Array.isArray(payload.data?.markets?.items)) throw new Error("Morpho discovery response unavailable");
  return payload.data.markets.items.map((item) => ({
    id: item.marketId,
    loanToken: item.loanToken.address,
    collateralToken: item.collateralToken?.address ?? zeroAddress,
    oracle: item.oracle?.address ?? zeroAddress,
    irm: item.irm,
    lltv: BigInt(item.lltv),
    ...(item.state ?? {}),
  }));
}

/** Discovery/analytics via the Morpho API; never used for critical state. */
export async function discoverMarketsFromApi(chainId: number): Promise<MorphoApiMarketSummary[]> {
  const cached = apiCache.get(chainId);
  if (cached && Date.now() - cached.at < API_TTL_MS) return cached.value;
  const pending = inFlightMarkets.get(chainId);
  if (pending) return pending;
  const promise = fetchMorphoMarkets(chainId)
    .then((value) => {
      apiCache.set(chainId, { at: Date.now(), value });
      inFlightMarkets.delete(chainId);
      return value;
    })
    .catch((error) => {
      inFlightMarkets.delete(chainId);
      throw error;
    });
  inFlightMarkets.set(chainId, promise);
  return promise;
}
