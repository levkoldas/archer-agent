/**
 * DEX Screener provider surface (§7, §27, §54). Client + schemas + URL
 * helpers. `pairId` values are opaque provider identifiers — never EVM
 * addresses — and the web embed URL is always derived from the known provider
 * origin + chain slug + persisted pair id, never from arbitrary user input.
 */
import { DEXSCREENER_HTTPS_ORIGIN, DEXSCREENER_ROBINHOOD_CHAIN_SLUG } from "@robinhood-agent/config";
import { dexScreenerClient, DexScreenerClient } from "./client.js";

export { dexScreenerClient, DexScreenerClient };
export type { DexScreenerClientOptions } from "./client.js";
export {
  dexScreenerPairResponseSchema,
  dexScreenerPairSchema,
  dexScreenerTokenPairsResponseSchema,
  dexScreenerTokensResponseSchema,
  dexScreenerTokenSchema,
  dexScreenerTxnWindowSchema,
} from "./schemas.js";
export type {
  DexScreenerPair,
  DexScreenerPairResponse,
  DexScreenerToken,
  DexScreenerTxnWindow,
} from "./schemas.js";

/** Embed parameters documented by DEX Screener's "Embed this chart" action. */
const DEXSCREENER_EMBED_PARAMS = "embed=1&info=0&theme=dark&trades=0";

/** Build the canonical DEX Screener pair page URL from a provider pair id. */
export function buildDexScreenerPairUrl(pairId: string | null | undefined): string | null {
  if (!pairId || pairId.length === 0) return null;
  const encoded = encodeURIComponent(pairId);
  return `${DEXSCREENER_HTTPS_ORIGIN}/${DEXSCREENER_ROBINHOOD_CHAIN_SLUG}/${encoded}`;
}

/**
 * Build the cross-origin embedded chart URL for a selected pair (§27):
 * `https://dexscreener.com/robinhood/{pairId}?embed=1&info=0&theme=dark&trades=0`.
 *
 * The pair id is validated as an opaque non-empty provider identifier and
 * URL-encoded so it can never inject query parameters or path separators.
 * The hostname is a compile-time constant — the browser never accepts an
 * arbitrary iframe URL from user input.
 */
export function buildDexScreenerEmbedUrl(pairId: string | null | undefined): string | null {
  const pairUrl = buildDexScreenerPairUrl(pairId);
  return pairUrl ? `${pairUrl}?${DEXSCREENER_EMBED_PARAMS}` : null;
}

/**
 * Validate a provider-returned pair URL (§54). The REST API supplies `url`
 * for navigation; before storing or serving it we require HTTPS, the exact
 * DEX Screener origin (or an explicitly approved subdomain), and no
 * credentials/userinfo. Returns null when the URL is not safe to serve.
 */
export function validateDexScreenerPairUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  const expectedHost = new URL(DEXSCREENER_HTTPS_ORIGIN).hostname;
  if (parsed.hostname !== expectedHost && !parsed.hostname.endsWith(`.${expectedHost}`)) return null;
  return parsed.toString();
}
