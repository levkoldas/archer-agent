import { STOCK_TOKEN_CHAIN_ID, listActiveRhjStockTokens } from "@robinhood-agent/db";
import { getCachedStocksOverview } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UNIVERSE_CACHE_CONTROL = "private, no-store";

/**
 * GET /api/terminal/universe — Terminal market list (§65). Local RHJ/DEX
 * state only; this route must NEVER call DEX Screener or RHJ because a page
 * was opened. The worker owns upstream collection.
 */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 64);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50), 1), 250);
    const cursor = (url.searchParams.get("cursor") ?? "").slice(0, 128);

    const [overview, active] = await Promise.all([
      getCachedStocksOverview(STOCK_TOKEN_CHAIN_ID),
      listActiveRhjStockTokens(STOCK_TOKEN_CHAIN_ID),
    ]);
    const uidBySymbol = new Map<string, string>();
    for (const token of active) {
      if (token.uid) uidBySymbol.set(token.symbol.toUpperCase(), token.uid);
    }

    let rows = overview.tokens.map((row) => {
      const uid = uidBySymbol.get(row.symbol.toUpperCase()) ?? null;
      return {
        uid,
        symbol: row.symbol,
        name: row.name,
        logoUrl: row.logoUrl,
        tokenAddress: row.tokenAddress,
        status:
          row.reference.health === "halted"
            ? "halted"
            : row.reference.health === "healthy" || row.reference.health === "stale"
              ? "active"
              : "inactive",
        reference: {
          priceUsd: row.reference.priceUsd,
          health: row.reference.health,
          observedAt: row.reference.observedAt,
        },
        dex: {
          status: row.dex.status,
          priceUsd: row.dex.priceUsd,
          liquidityUsd: row.dex.liquidityUsd,
          volume24hUsd: row.dex.volume24hUsd,
          change24hPct: row.dex.change24hPct,
          observedAt: row.dex.observedAt,
        },
      };
    });

    if (q) {
      rows = rows.filter(
        (row) =>
          row.symbol.toLowerCase().includes(q) ||
          row.name.toLowerCase().includes(q) ||
          (row.uid ?? "").toLowerCase().includes(q) ||
          row.tokenAddress.toLowerCase().includes(q),
      );
    }

    // Cursor pagination over the filtered list: cursor is the last-seen
    // symbol (stable sort key).
    rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
    if (cursor) {
      const index = rows.findIndex((row) => row.symbol > cursor);
      rows = index >= 0 ? rows.slice(index) : [];
    }
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const nextCursor = hasMore ? (page[page.length - 1]?.symbol ?? null) : null;

    return Response.json(
      {
        generatedAt: overview.generatedAt,
        chainId: STOCK_TOKEN_CHAIN_ID,
        tokens: page,
        hasMore,
        nextCursor,
      },
      { headers: { "cache-control": UNIVERSE_CACHE_CONTROL } },
    );
  } catch (error) {
    return apiError(error);
  }
}
