/**
 * Server-side Terminal helpers (§29, §38, §65). Session/wallet resolution and
 * canonical asset-uid resolution shared by the /api/terminal/* routes.
 * Browser is untrusted: the server owns asset identity, chain, wallet binding,
 * eligibility and every executable field.
 */
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import {
  resolveExecutionCapability,
  resolveStockTokenTradeAsset,
  TerminalTradeError,
} from "@robinhood-agent/chain-service";
import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { getAddress, isAddress, type Address } from "viem";
import { requireSession } from "@/lib/session";

export interface TerminalContext {
  userId: string;
  network: ReturnType<typeof robinhoodChainNetwork>;
  walletAddress: Address | null;
  executionAccountId: string | null;
}

export async function resolveTerminalContext(request: Request): Promise<TerminalContext> {
  const session = await requireSession(request);
  const network = robinhoodChainNetwork();
  const capability = await resolveExecutionCapability(session.user.id, network.id);
  const walletAddress = capability?.walletAddress ? getAddress(capability.walletAddress) : null;
  return {
    userId: session.user.id,
    network,
    walletAddress,
    executionAccountId: capability?.executionAccountId ?? null,
  };
}

export function requireTerminalWallet(context: TerminalContext): Address {
  if (!context.walletAddress) {
    throw new TerminalTradeError("wallet_not_connected");
  }
  return context.walletAddress;
}

export interface ResolvedTerminalAsset {
  uid: string;
  symbol: string;
  name: string;
  tokenAddress: Address;
  currentMultiplier: string | null;
  pendingMultiplier: string | null;
  status: string;
  /** RHJ tradingCapabilities — underlying-market context only, never an
   * onchain market-hours gate (§56). */
  tradingCapabilities: Array<{ capability: string; value?: string | boolean }>;
}

/**
 * Resolve a canonical Terminal asset. Accepts the authoritative RHJ UID,
 * a canonical contract address, or a symbol for convenience — the server
 * always resolves back to the canonical RHJ UID + chain-4663 deployment.
 * The `assetUid` path value may be a raw uid, a `symbol:XYZ` or `token:0x…`
 * encoded form (deep links from stocks surfaces, §19).
 */
export async function resolveTerminalAsset(
  context: TerminalContext,
  lookup: { assetUid?: string; token?: string; symbol?: string },
): Promise<ResolvedTerminalAsset> {
  const raw = lookup.assetUid;
  const encoded = raw?.startsWith("symbol:") || raw?.startsWith("token:");
  const asset = await resolveStockTokenTradeAsset(context.network, {
    ...(lookup.assetUid && !encoded ? { uid: lookup.assetUid } : {}),
    ...(raw?.startsWith("token:") ? { address: raw.slice("token:".length) } : {}),
    ...(raw?.startsWith("symbol:") ? { symbol: raw.slice("symbol:".length) } : {}),
    ...(lookup.token ? { address: lookup.token } : {}),
    ...(lookup.symbol ? { symbol: lookup.symbol } : {}),
  });
  return {
    uid: asset.uid,
    symbol: asset.symbol,
    name: asset.name,
    tokenAddress: asset.tokenAddress,
    currentMultiplier: asset.currentMultiplier,
    pendingMultiplier: asset.pendingMultiplier,
    status: asset.status,
    tradingCapabilities: asset.tradingCapabilities,
  };
}

/** Terminal read API uses the same chain constant as the Stocks workspace. */
export const TERMINAL_CHAIN_ID = STOCK_TOKEN_CHAIN_ID;

export function requireAssetUid(value: string | null): string {
  if (!value || value.length === 0 || value.length > 128) {
    throw new TerminalTradeError(
      "asset_not_found",
      "This Stock Token could not be resolved from Robinhood's canonical registry.",
      404,
    );
  }
  return value;
}

export function canonicalTokenParam(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return isAddress(trimmed, { strict: false }) ? getAddress(trimmed) : null;
}

export { getAddress };
