import { ARCHER_HOLDER_MIN_BALANCE } from "@/lib/archer-token";

type ArcherHolderTierId = "t1" | "t2" | "t3";

type ArcherHolderTier = {
  id: ArcherHolderTierId;
  label: string;
  minBalance: string;
  /** Whole-token count used for display (1M, 5M, 10M). */
  minTokens: number;
  perks: readonly string[];
  docTitle: string;
  docBody: string;
  docHighlights: readonly string[];
};

const T1_BALANCE = ARCHER_HOLDER_MIN_BALANCE;
const T2_BALANCE = "5000000000000000000000000";
const T3_BALANCE = "10000000000000000000000000";

/** Display tiers. Keep min balances in sync with packages/config/src/constants.ts. */
export const ARCHER_HOLDER_TIERS: readonly ArcherHolderTier[] = [
  {
    id: "t1",
    label: "T1",
    minTokens: 1_000_000,
    minBalance: T1_BALANCE,
    perks: ["Priority agent queue", "Holder badge", "Elevated rate limits"],
    docTitle: "Priority lane",
    docBody: "The entry tier for verified $ARCHER holders on Robinhood Chain.",
    docHighlights: [
      "Light priority during busy agent hours",
      "Holder badge in the workspace",
      "Higher request ceiling vs standard members",
    ],
  },
  {
    id: "t2",
    label: "T2",
    minTokens: 5_000_000,
    minBalance: T2_BALANCE,
    perks: ["Faster queue placement", "Extended context", "Tool previews"],
    docTitle: "Conviction tier",
    docBody: "For holders building a meaningful $ARCHER stack. More room to run the agent hard.",
    docHighlights: [
      "Meaningfully faster queue placement vs T1",
      "Extended conversation and tool context",
      "Early previews of new chain-side tools",
    ],
  },
  {
    id: "t3",
    label: "T3",
    minTokens: 10_000_000,
    minBalance: T3_BALANCE,
    perks: ["Maximum throughput", "Experimental features", "Founding holder status"],
    docTitle: "Founding tier",
    docBody: "Top holder tier. The most agent headroom Archer ships today.",
    docHighlights: [
      "Maximum agent throughput tier in the product",
      "First access to experimental automations and flows",
      "Founding-holder recognition in the workspace (display)",
    ],
  },
] as const;

export const ARCHER_PERK_SUMMARY = "Priority queue · Holder badge · Tiered agent headroom";

export const TIER_MARKER_POSITIONS = [0, 50, 100] as const;

type ArcherHolderTierState = {
  currentTier: ArcherHolderTierId | null;
  currentIndex: number;
  balance: bigint;
  progressToNext: number;
  nextTier: ArcherHolderTier | null;
};

export function formatTierCount(tokens: number): string {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) {
    return `${tokens / 1_000_000}M`;
  }
  if (tokens >= 1_000 && tokens % 1_000 === 0) {
    return `${tokens / 1_000}K`;
  }
  return tokens.toLocaleString();
}

export function formatTierThreshold(tokens: number): string {
  return `${formatTierCount(tokens)}+ $ARCHER`;
}

function parseArcherBalance(balance: string | null | undefined): bigint {
  if (!balance) return 0n;
  try {
    return BigInt(balance);
  } catch {
    return 0n;
  }
}

export function resolveArcherHolderTierState(balance: string | null | undefined): ArcherHolderTierState {
  const value = parseArcherBalance(balance);
  let currentIndex = -1;

  for (let index = 0; index < ARCHER_HOLDER_TIERS.length; index += 1) {
    const tier = ARCHER_HOLDER_TIERS[index];
    if (tier && value >= BigInt(tier.minBalance)) {
      currentIndex = index;
    }
  }

  const currentTier = currentIndex >= 0 ? ARCHER_HOLDER_TIERS[currentIndex]!.id : null;
  const nextTier = currentIndex < ARCHER_HOLDER_TIERS.length - 1 ? ARCHER_HOLDER_TIERS[currentIndex + 1]! : null;

  let progressToNext = 0;
  if (nextTier) {
    const floor = currentIndex >= 0 ? BigInt(ARCHER_HOLDER_TIERS[currentIndex]!.minBalance) : 0n;
    const ceiling = BigInt(nextTier.minBalance);
    const span = ceiling - floor;
    if (span > 0n) {
      const clamped = value > ceiling ? ceiling : value < floor ? floor : value;
      progressToNext = Number(((clamped - floor) * 100n) / span);
    }
  } else if (currentIndex >= 0) {
    progressToNext = 100;
  }

  return {
    currentTier,
    currentIndex,
    balance: value,
    progressToNext,
    nextTier,
  };
}

export function unifiedTrackFill(balance: bigint): number {
  if (balance <= 0n) return 0;

  const lastIndex = ARCHER_HOLDER_TIERS.length - 1;
  const topTier = ARCHER_HOLDER_TIERS[lastIndex];
  if (topTier && balance >= BigInt(topTier.minBalance)) return 100;

  for (let index = 0; index < ARCHER_HOLDER_TIERS.length; index += 1) {
    const tier = ARCHER_HOLDER_TIERS[index];
    if (!tier) continue;
    const tierMin = BigInt(tier.minBalance);
    if (balance >= tierMin) continue;

    const previousMin = index > 0 ? BigInt(ARCHER_HOLDER_TIERS[index - 1]!.minBalance) : 0n;
    const span = tierMin - previousMin;
    const posStart = index > 0 ? TIER_MARKER_POSITIONS[index - 1]! : 0;
    const posEnd = TIER_MARKER_POSITIONS[index]!;
    if (span <= 0n) return posStart;

    const clamped = balance < previousMin ? previousMin : balance;
    const segmentProgress = Number(((clamped - previousMin) * 100n) / span) / 100;
    return posStart + segmentProgress * (posEnd - posStart);
  }

  return 100;
}

export function tierMarkerReached(balance: bigint, tierIndex: number): boolean {
  const tier = ARCHER_HOLDER_TIERS[tierIndex];
  if (!tier) return false;
  return balance >= BigInt(tier.minBalance);
}
