import { fingerprint, SingleFlight } from "@robinhood-agent/cache";
import { isDeepStrictEqual } from "node:util";
/**
 * Dynamic Stock Token registry (§17.2, §17.3). The official Stock Token table
 * is generated dynamically from the onchain registry — individual contract
 * addresses must never be hard-coded. RHJ `/assets` supplies the canonical
 * UID + per-chain deployment addresses; we verify the onchain contract
 * matches (uid + official address + chain id) so counterfeit ticker
 * look-alikes are never treated as canonical.
 */
import { getAddress, type Address } from "viem";
import { erc20Abi } from "@robinhood-agent/chain/abi";
import { readContractMulti } from "@robinhood-agent/chain/contract";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import { Decimal } from "decimal.js";
import { rhjClient, type RhjStockTokenAsset } from "./rhj-client.js";

const ERC20_SCALE = new Decimal("1000000000000000000");

const stockTokenIdentityAbi = [
  {
    type: "function",
    name: "uid",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bytes32" }],
  },
] as const;

interface StockTokenDeployment {
  chainId: number;
  address: Address;
  verified: boolean;
  verification: "not_checked" | "unavailable" | "mismatch" | "verified";
  lastVerifiedAt?: string;
}

export interface StockToken {
  uid: string;
  symbol: string;
  name: string;
  isin?: string;
  sourceVersion?: string;
  sourceGeneratedAt?: string;
  deployments: StockTokenDeployment[];
  currentMultiplier: Decimal | null;
  pendingMultiplier: Decimal | null;
  pendingMultiplierEffectiveAt: string | null;
  status: string;
  logo?: string;
  tradingCapabilities: { capability: string; value?: string | boolean }[];
  canonicalForChain?: (chainId: number) => Address | null;
}

interface StockTokenPosition {
  token: StockToken;
  chainId: number;
  address: Address;
  /** Raw ERC-20 token balance in base units (§17.3). */
  rawBalance: bigint;
  /** Share-equivalent balance = rawBalance × uiMultiplier / 1e18. */
  shareEquivalent: Decimal;
  /** tokenValue = tokenBalance × tokenFeedPrice (feed already multiplier-adjusted). */
  tokenValueUsd: Decimal | null;
  multiplier: Decimal | null;
}

function parseMultiplier(value: string | null | undefined): Decimal | null {
  if (!value) return null;
  try {
    return new Decimal(value);
  } catch {
    return null;
  }
}

function normalizeAsset(asset: RhjStockTokenAsset): StockToken {
  const deployments: StockTokenDeployment[] = [];
  for (const { chainId, address: rawAddress } of asset.deployments) {
    const address = getAddress(rawAddress);
    const existing = deployments.find((deployment) => deployment.chainId === chainId);
    if (existing) {
      if (existing.address !== address) {
        throw new Error(`RHJ asset ${asset.uid} has conflicting deployments on chain ${chainId}`);
      }
      continue;
    }
    deployments.push({ chainId, address, verified: false, verification: "not_checked" });
  }
  if (deployments.length > 1) deployments.sort((left, right) => left.chainId - right.chainId);
  return {
    uid: asset.uid.toLowerCase(),
    symbol: asset.symbol,
    name: asset.name,
    ...(asset.isin ? { isin: asset.isin } : {}),
    ...(asset.sourceVersion ? { sourceVersion: asset.sourceVersion } : {}),
    ...(asset.generatedAt ? { sourceGeneratedAt: asset.generatedAt } : {}),
    deployments,
    currentMultiplier: parseMultiplier(asset.currentMultiplier),
    pendingMultiplier: parseMultiplier(asset.pendingMultiplier),
    pendingMultiplierEffectiveAt: asset.pendingMultiplierEffectiveAt ?? null,
    status: asset.status,
    ...(asset.logo ? { logo: asset.logo } : {}),
    tradingCapabilities:
      asset.tradingCapabilities?.map((capability) => ({
        capability: capability.capability,
        ...(capability.value !== undefined ? { value: capability.value } : {}),
      })) ?? [],
  };
}

const registryFlights = new SingleFlight();
const VERIFICATION_BATCH_SIZE = 50;

async function verifyDeployments(network: ChainNetwork, tokens: StockToken[], signal: AbortSignal): Promise<void> {
  const candidates = tokens.flatMap((token) => {
    const deployment = token.deployments.find((item) => item.chainId === network.id);
    if (!deployment) return [];
    deployment.verification = "unavailable";
    return [{ token, deployment }];
  });

  // Independent requests for every getter exhausted small VPS hosts and
  // upstream RPC pools. Multicall bounds requests and retained responses.
  for (let offset = 0; offset < candidates.length; offset += VERIFICATION_BATCH_SIZE) {
    signal.throwIfAborted();
    const batch = candidates.slice(offset, offset + VERIFICATION_BATCH_SIZE);
    let results: Awaited<ReturnType<typeof readContractMulti>>;
    try {
      results = await readContractMulti(
        network,
        batch.flatMap(({ deployment }) => [
          { address: deployment.address, abi: stockTokenIdentityAbi, functionName: "uid" },
          { address: deployment.address, abi: erc20Abi, functionName: "symbol" },
          { address: deployment.address, abi: erc20Abi, functionName: "decimals" },
        ]),
      );
    } catch {
      continue;
    }

    for (const [index, candidate] of batch.entries()) {
      const uid = results[index * 3];
      const symbol = results[index * 3 + 1];
      const decimals = results[index * 3 + 2];
      if (
        (uid?.success && (typeof uid.result !== "string" || uid.result.toLowerCase() !== candidate.token.uid)) ||
        (symbol?.success && (typeof symbol.result !== "string" || symbol.result.toUpperCase() !== candidate.token.symbol.toUpperCase())) ||
        (decimals?.success && decimals.result !== 18)
      ) {
        candidate.deployment.verification = "mismatch";
      } else if (uid?.success && symbol?.success && decimals?.success) {
        candidate.deployment.verification = "verified";
        candidate.deployment.verified = true;
        candidate.deployment.lastVerifiedAt = new Date().toISOString();
      }
    }
  }
}

async function loadStockTokenRegistry(
  network: ChainNetwork,
  verifyOnchain: boolean,
  signal: AbortSignal,
): Promise<StockToken[]> {
  const assets = await rhjClient.getAssets({ mode: "strict", signal });
  const byUid = new Map<string, StockToken>();
  const deploymentKeys = new Set<string>();
  for (const asset of assets) {
    const token = normalizeAsset(asset);
    const existing = byUid.get(token.uid);
    if (existing) {
      if (!isDeepStrictEqual(existing, token)) throw new Error(`RHJ returned conflicting rows for asset ${token.uid}`);
      continue;
    }
    for (const { chainId, address } of token.deployments) {
      const key = `${chainId}:${address}`;
      if (deploymentKeys.has(key)) throw new Error(`RHJ returned multiple asset UIDs for deployment ${key}`);
      deploymentKeys.add(key);
    }
    byUid.set(token.uid, token);
  }
  const tokens = [...byUid.values()];
  if (verifyOnchain) await verifyDeployments(network, tokens, signal);
  return tokens;
}

function bindCanonicalAddress(token: StockToken): StockToken {
  token.canonicalForChain = (chainId) =>
    token.deployments.find((deployment) => deployment.chainId === chainId && deployment.verified)?.address ?? null;
  return token;
}

function copyStockToken(token: StockToken): StockToken {
  return bindCanonicalAddress({
    ...token,
    deployments: token.deployments.map((deployment) => ({ ...deployment })),
    currentMultiplier: token.currentMultiplier === null ? null : new Decimal(token.currentMultiplier),
    pendingMultiplier: token.pendingMultiplier === null ? null : new Decimal(token.pendingMultiplier),
    tradingCapabilities: token.tradingCapabilities.map((capability) => ({ ...capability })),
  });
}

function readStockTokenRegistry(network: ChainNetwork): Promise<StockToken[]> {
  const key = fingerprint([network.id, network.rpcUrls]);
  return registryFlights.run(key, 120_000, (signal) => loadStockTokenRegistry(network, true, signal));
}

/** Independently observe RHJ deployments for ingestion; never join an older read. */
export async function refreshStockTokenRegistry(
  network: ChainNetwork,
  options: { verifyOnchain?: boolean } = {},
): Promise<StockToken[]> {
  const tokens = await registryFlights.run(
    "", 120_000, (signal) => loadStockTokenRegistry(network, options.verifyOnchain !== false, signal), undefined, false,
  );
  for (const token of tokens) bindCanonicalAddress(token);
  return tokens;
}

export async function listStockTokens(network: ChainNetwork): Promise<StockToken[]> {
  return (await readStockTokenRegistry(network)).map(copyStockToken);
}

export async function getStockToken(network: ChainNetwork, symbol: string): Promise<StockToken | null> {
  const normalized = symbol.toUpperCase();
  let match: StockToken | undefined;
  for (const token of await readStockTokenRegistry(network)) {
    if (token.symbol.toUpperCase() !== normalized) continue;
    if (match) return null;
    match = token;
  }
  return match ? copyStockToken(match) : null;
}

/** Resolve a Stock Token by its canonical RHJ asset UID (stable across chain deployments). */
export async function getStockTokenByUid(network: ChainNetwork, uid: string): Promise<StockToken | null> {
  const normalized = uid.toLowerCase();
  const token = (await readStockTokenRegistry(network)).find((item) => item.uid === normalized);
  return token ? copyStockToken(token) : null;
}

/** Resolve a verified canonical Stock Token by deployment address. */
export async function getStockTokenByAddress(network: ChainNetwork, address: Address): Promise<StockToken | null> {
  const canonical = getAddress(address);
  const token = (await readStockTokenRegistry(network)).find((item) =>
    item.deployments.some((deployment) =>
      deployment.chainId === network.id && deployment.verified && deployment.address === canonical,
    ),
  );
  return token ? copyStockToken(token) : null;
}

// ---------------------------------------------------------------------------
// §17.3 Multiplier semantics
// ---------------------------------------------------------------------------

/** shareEquivalent = rawBalance × uiMultiplier / 1e18. */
export function shareEquivalentBalance(rawBalance: bigint, uiMultiplier: Decimal): Decimal {
  return new Decimal(rawBalance.toString()).mul(uiMultiplier).div(ERC20_SCALE);
}

/** tokenValue = tokenBalance × tokenFeedPrice (feed is multiplier-adjusted). */
export function tokenValueUsd(rawBalance: bigint, tokenFeedPrice: Decimal): Decimal {
  return new Decimal(rawBalance.toString()).mul(tokenFeedPrice).div(ERC20_SCALE);
}

/** Read every verified Stock Token balance through bounded multicall batches. */
export async function readStockTokenPositions(
  network: ChainNetwork,
  tokens: StockToken[],
  owner: Address,
): Promise<StockTokenPosition[]> {
  const candidates = tokens.flatMap((token) => {
    const address = token.canonicalForChain?.(network.id);
    return address ? [{ token, address }] : [];
  });
  const positions: StockTokenPosition[] = [];

  for (let offset = 0; offset < candidates.length; offset += VERIFICATION_BATCH_SIZE * 2) {
    const batch = candidates.slice(offset, offset + VERIFICATION_BATCH_SIZE * 2);
    let results: Awaited<ReturnType<typeof readContractMulti>>;
    try {
      results = await readContractMulti(
        network,
        batch.map(({ address }) => ({
          address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [owner],
        })),
      );
    } catch {
      continue;
    }

    for (const [index, candidate] of batch.entries()) {
      const result = results[index];
      if (result?.success !== true || typeof result.result !== "bigint" || result.result === 0n) continue;
      const multiplier = candidate.token.currentMultiplier ?? new Decimal(1);
      positions.push({
        token: candidate.token,
        chainId: network.id,
        address: candidate.address,
        rawBalance: result.result,
        shareEquivalent: shareEquivalentBalance(result.result, multiplier),
        tokenValueUsd: null,
        multiplier,
      });
    }
  }

  return positions;
}
