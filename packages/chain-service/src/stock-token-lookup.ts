/**
 * Canonical Stock Token query lookup (§19-§26). Resolves a human-language
 * query (company name or ticker) to a canonical ACTIVE RHJ Stock Token from
 * the persisted registry — deterministically, with no brokerage, no managed
 * RPC, no new RHJ request and no Dexscreener request.
 *
 * The persisted `rhj` registry is the identity source of truth: the overview
 * cache is a presentation/read optimization and is deliberately never used
 * for identity resolution, so a failed overview-cache rebuild cannot make
 * canonical Stock Token identity disappear.
 *
 * Matching is explicit-class ranking (§25) with stable symbol-ascending
 * ordering for ambiguity (§26). No probabilistic fuzzy matching and no
 * LLM-based asset resolution.
 */
import { z } from "zod";
import {
  listActiveRhjStockTokens,
  resolveRhjStockTokenBySymbol,
  STOCK_TOKEN_CHAIN_ID,
  type ActiveRhjStockToken,
} from "@robinhood-agent/db";

// ---------------------------------------------------------------------------
// Public contract (§21)
// ---------------------------------------------------------------------------

const stockTokenLookupCandidateSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  tokenAddress: z.string(),
});

export const stockTokenLookupResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("resolved"),
    token: stockTokenLookupCandidateSchema,
  }),

  z.object({
    status: z.literal("ambiguous"),
    candidates: z.array(stockTokenLookupCandidateSchema).min(2).max(5),
  }),

  z.object({
    status: z.literal("not_found"),
  }),
]);

export type StockTokenLookupResult = z.infer<typeof stockTokenLookupResultSchema>;

// ---------------------------------------------------------------------------
// Deterministic normalization (§23)
// ---------------------------------------------------------------------------

/** Unicode NFKC → trim → collapse repeated whitespace → lowercase (§23). */
function normalizeText(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Ticker-safe form: letter-led, letters/digits/dots, ≤ 16 chars (§23.1). */
const TICKER_PATTERN = /^[a-z][a-z0-9.]{0,15}$/;

/** Controlled presentation suffixes (§23.2), removed only as trailing modifiers. */
const PRESENTATION_SUFFIXES = ["stock token", "stock", "shares", "chart", "price", "quote"];

/** Controlled leading command phrases (§23.3), removed only as leading command language. */
const LEADING_PRESENTATION_PHRASES = ["show me", "show", "open", "find"];

/** Common terminal legal suffixes (§24), removed from the search form only. */
const LEGAL_SUFFIX_PATTERN = /\s+(inc\.?|corp\.?|corporation|ltd\.?|limited|plc)$/;

/** Trailing possessive ("apple's" → "apple"). */
function stripPossessive(value: string): string {
  return value.replace(/'s$/, "");
}

/**
 * Derive a presentation-stripped variant of the normalized query without
 * destructively rewriting the only query value (§23). Leading command phrases
 * are removed first, then trailing presentation suffixes.
 */
function stripPresentationModifiers(value: string): string {
  let result = value;
  for (const phrase of LEADING_PRESENTATION_PHRASES) {
    if (result === phrase) return "";
    if (result.startsWith(`${phrase} `)) {
      result = result.slice(phrase.length + 1).trim();
      break;
    }
  }
  for (const suffix of PRESENTATION_SUFFIXES) {
    if (result === suffix) return "";
    if (result.endsWith(` ${suffix}`)) {
      result = result.slice(0, result.length - suffix.length - 1).trim();
      break;
    }
  }
  return result;
}

/**
 * Derive the plausible ticker candidate from a single-token variant. A
 * leading `$` sigil is stripped; arbitrary `$...` strings are not treated as
 * valid without passing normal ticker validation (§23.1).
 */
function deriveTickerCandidate(value: string): string | null {
  if (!value || value.includes(" ")) return null;
  let candidate = value;
  if (candidate.startsWith("$")) candidate = candidate.slice(1);
  if (!TICKER_PATTERN.test(candidate)) return null;
  return candidate;
}

/** Company-name normalization for lookup only — never alters the canonical display name (§24). */
function simplifiedCompanyName(name: string): string {
  return normalizeText(name).replace(LEGAL_SUFFIX_PATTERN, "").trim();
}

// ---------------------------------------------------------------------------
// Current registry identity is read from PostgreSQL on every lookup.
// ---------------------------------------------------------------------------

interface NormalizedToken extends ActiveRhjStockToken {
  normSymbol: string;
  normName: string;
  simplified: string;
}

async function loadNormalizedRegistry(chainId: number): Promise<NormalizedToken[]> {
  const tokens = await listActiveRhjStockTokens(chainId);
  const normalized = tokens.map((token) => ({
    ...token,
    normSymbol: normalizeText(token.symbol),
    normName: normalizeText(token.name),
    simplified: simplifiedCompanyName(token.name),
  }));
  return normalized;
}

// ---------------------------------------------------------------------------
// Deterministic match ranking (§25)
// ---------------------------------------------------------------------------

/** Explicit match classes, lower is better. */
type MatchClass = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

const EXACT_TICKER: MatchClass = 1;
const EXACT_CANONICAL_NAME: MatchClass = 2;
const EXACT_SIMPLIFIED_NAME: MatchClass = 3;
const TICKER_PREFIX: MatchClass = 4;
const CANONICAL_NAME_PREFIX: MatchClass = 5;
const SIMPLIFIED_NAME_PREFIX: MatchClass = 6;
const NAME_TOKEN_PREFIX: MatchClass = 7;
const NAME_SUBSTRING: MatchClass = 8;

/** Substring matching requires a reasonable query length (§25). */
const SUBSTRING_MIN_LENGTH = 2;

function matchClassFor(token: NormalizedToken, query: string): MatchClass | null {
  const queryStripped = stripPossessive(query);
  const symbol = token.normSymbol;
  const canonical = token.normName;
  const simplified = token.simplified;

  if (queryStripped === symbol) return EXACT_TICKER;
  if (queryStripped === canonical) return EXACT_CANONICAL_NAME;
  if (queryStripped === simplified) return EXACT_SIMPLIFIED_NAME;
  if (symbol.startsWith(queryStripped) && queryStripped.length < symbol.length) return TICKER_PREFIX;
  if (canonical.startsWith(queryStripped)) return CANONICAL_NAME_PREFIX;
  if (simplified.startsWith(queryStripped)) return SIMPLIFIED_NAME_PREFIX;
  if (simplified.split(" ").some((tokenName) => tokenName.startsWith(queryStripped))) return NAME_TOKEN_PREFIX;
  if (queryStripped.length >= SUBSTRING_MIN_LENGTH && simplified.includes(queryStripped)) return NAME_SUBSTRING;
  return null;
}

function candidateFrom(token: ActiveRhjStockToken): z.infer<typeof stockTokenLookupCandidateSchema> {
  return { symbol: token.symbol, name: token.name, tokenAddress: token.tokenAddress };
}

// ---------------------------------------------------------------------------
// Resolution (§19, §22)
// ---------------------------------------------------------------------------

/**
 * Resolve a user-facing query to the canonical active RHJ Stock Token.
 *
 * Fast path: a ticker-safe single-token query is one direct indexed registry
 * lookup (`resolveRhjStockTokenBySymbol`) — no full-registry scan for
 * requests like `AAPL` or `$AAPL`. Otherwise the active registry is loaded
 * once and matched deterministically by explicit match class.
 *
 * Infrastructure failures throw; callers (agent tools) map them to a safe
 * presentation-level `unavailable` state.
 */
export async function resolveStockTokenQuery(
  rawQuery: string,
  chainId: number = STOCK_TOKEN_CHAIN_ID,
): Promise<StockTokenLookupResult> {
  const normalized = normalizeText(rawQuery);
  if (!normalized) return { status: "not_found" };

  const stripped = stripPresentationModifiers(normalized);
  const nameQuery = stripped.length > 0 ? stripped : normalized;

  // Exact-symbol fast path (§22).
  const tickerCandidate = deriveTickerCandidate(nameQuery);
  if (tickerCandidate) {
    const direct = await resolveRhjStockTokenBySymbol(chainId, tickerCandidate.toUpperCase());
    if (direct) {
      return { status: "resolved", token: candidateFrom(direct) };
    }
  }

  // Deterministic company-name matching (§25). The active registry (with
  // normalized forms) is read from the current persisted rows.
  const tokens = await loadNormalizedRegistry(chainId);
  let bestClass: MatchClass | null = null;
  const matches: ActiveRhjStockToken[] = [];
  for (const token of tokens) {
    const cls = matchClassFor(token, nameQuery);
    if (cls === null) continue;
    if (bestClass === null || cls < bestClass) {
      bestClass = cls;
      matches.length = 0;
      matches.push(token);
    } else if (cls === bestClass) {
      matches.push(token);
    }
  }

  if (bestClass === null || matches.length === 0) return { status: "not_found" };
  if (matches.length === 1) {
    return { status: "resolved", token: candidateFrom(matches[0] as ActiveRhjStockToken) };
  }
  const candidates = matches
    .slice()
    .sort((a, b) => a.symbol.localeCompare(b.symbol))
    .slice(0, 5)
    .map(candidateFrom);
  return { status: "ambiguous", candidates };
}
