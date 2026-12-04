/**
 * Client-safe $ARCHER constants. Keep in sync with packages/config/src/constants.ts.
 */
export const ARCHER_TOKEN_ADDRESS = "0x2ca41249485eb6f71981872461d0fca32058fd78" as const;
export const ARCHER_TOKEN_DECIMALS = 18;
export const ARCHER_HOLDER_MIN_BALANCE = "1000000000000000000000000" as const;
export const ARCHER_DEXSCREENER_URL =
  "https://dexscreener.com/robinhood/0xed6ed778a88e29d9e77d829c04c402429cb8046e93fc92483d9e00da8940d1d6" as const;
export const ARCHER_PERKS_DOCS_PATH = "/docs#archer-perks" as const;
export const ROBINHOOD_CHAIN_MAINNET_CHAIN_ID = 4663 as const;

export type ArcherMembershipTier = "member" | "holder";

export type ArcherStatusResponse = {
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

const ARCHER_BANNER_DISMISS_KEY = "archer-hold-banner-dismissed-at";
const ARCHER_BANNER_DISMISS_MS = 7 * 24 * 60 * 60 * 1000;

export function formatArcherBalance(balance: string | null, decimals = ARCHER_TOKEN_DECIMALS): string | null {
  if (!balance) return null;
  const value = BigInt(balance);
  if (value === 0n) return "0";
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const fraction = value % base;
  if (fraction === 0n) return whole.toString();
  const fractionText = fraction.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole}.${fractionText}`;
}

export function archerHoldBannerDismissed(): boolean {
  if (typeof window === "undefined") return false;
  const raw = window.localStorage.getItem(ARCHER_BANNER_DISMISS_KEY);
  if (!raw) return false;
  const dismissedAt = Number(raw);
  if (!Number.isFinite(dismissedAt)) return false;
  return Date.now() - dismissedAt < ARCHER_BANNER_DISMISS_MS;
}

export function dismissArcherHoldBanner(): void {
  window.localStorage.setItem(ARCHER_BANNER_DISMISS_KEY, String(Date.now()));
}
