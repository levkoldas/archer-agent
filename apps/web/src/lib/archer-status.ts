import "server-only";

import { asc, desc, eq } from "drizzle-orm";
import { getAddress } from "viem";
import {
  ARCHER_HOLDER_MIN_BALANCE,
  ARCHER_TOKEN_ADDRESS,
  ARCHER_TOKEN_DECIMALS,
  ROBINHOOD_CHAIN_MAINNET_CHAIN_ID,
} from "@robinhood-agent/config";
import { erc20Abi } from "@robinhood-agent/chain/abi";
import { readContract } from "@robinhood-agent/chain/contract";
import { db, schema } from "@robinhood-agent/db";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain/networks";

export type ArcherMembershipTier = "member" | "holder";

type ArcherStatus = {
  contract: typeof ARCHER_TOKEN_ADDRESS;
  chainId: typeof ROBINHOOD_CHAIN_MAINNET_CHAIN_ID;
  decimals: typeof ARCHER_TOKEN_DECIMALS;
  threshold: typeof ARCHER_HOLDER_MIN_BALANCE;
  tier: ArcherMembershipTier;
  isHolder: boolean;
  wallet: string | null;
  balance: string | null;
  benefits: readonly string[];
};

const MEMBER_BENEFITS = [
  "Saved chats and account features",
  "Full agent tool access when signed in",
  "Robinhood Chain wallet linking",
] as const;

const HOLDER_BENEFITS = [
  "Higher agent request limits (T1+ at 1M $ARCHER)",
  "Saved chats and account features",
  "Robinhood Chain wallet linking",
  "$ARCHER holder badge",
] as const;

async function primaryLinkedWallet(userId: string): Promise<string | null> {
  const wallets = await db
    .select({ address: schema.walletAddress.address, isPrimary: schema.walletAddress.isPrimary })
    .from(schema.walletAddress)
    .where(eq(schema.walletAddress.userId, userId))
    .orderBy(desc(schema.walletAddress.isPrimary), asc(schema.walletAddress.createdAt))
    .limit(5);
  const primary = wallets.find((wallet) => wallet.isPrimary) ?? wallets[0];
  return primary?.address ?? null;
}

async function resolveArcherStatus(userId: string): Promise<ArcherStatus> {
  const base = {
    contract: ARCHER_TOKEN_ADDRESS,
    chainId: ROBINHOOD_CHAIN_MAINNET_CHAIN_ID,
    decimals: ARCHER_TOKEN_DECIMALS,
    threshold: ARCHER_HOLDER_MIN_BALANCE,
  } satisfies Pick<ArcherStatus, "contract" | "chainId" | "decimals" | "threshold">;

  const wallet = await primaryLinkedWallet(userId);
  if (!wallet) {
    return {
      ...base,
      tier: "member",
      isHolder: false,
      wallet: null,
      balance: null,
      benefits: MEMBER_BENEFITS,
    };
  }

  let balance: bigint;
  try {
    const network = robinhoodChainNetwork();
    const result = await readContract(network, {
      address: getAddress(ARCHER_TOKEN_ADDRESS),
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [getAddress(wallet)],
    });
    balance = typeof result === "bigint" ? result : BigInt(String(result));
  } catch {
    return {
      ...base,
      tier: "member",
      isHolder: false,
      wallet,
      balance: null,
      benefits: MEMBER_BENEFITS,
    };
  }

  const isHolder = balance >= BigInt(ARCHER_HOLDER_MIN_BALANCE);
  return {
    ...base,
    tier: isHolder ? "holder" : "member",
    isHolder,
    wallet,
    balance: balance.toString(),
    benefits: isHolder ? HOLDER_BENEFITS : MEMBER_BENEFITS,
  };
}

const HOLDER_STATUS_TTL_SECONDS = 300;

const holderStatusCache = new Map<string, { at: number; status: ArcherStatus }>();

/**
 * $ARCHER holder tier with a short in-process TTL (§15.1). Holder status only
 * changes on token transfer, and this runs on every chat submission and shell
 * render, so caching avoids a chain RPC per request. The API route still
 * allows an explicit bypass via a cache-busting query when needed.
 */
export async function resolveArcherStatusCached(userId: string, bypass = false): Promise<ArcherStatus> {
  if (!bypass) {
    const cached = holderStatusCache.get(userId);
    if (cached && Date.now() - cached.at < HOLDER_STATUS_TTL_SECONDS * 1000) return cached.status;
  }
  const status = await resolveArcherStatus(userId);
  holderStatusCache.set(userId, { at: Date.now(), status });
  return status;
}

export async function isArcherHolder(userId: string): Promise<boolean> {
  const status = await resolveArcherStatusCached(userId);
  return status.isHolder;
}
