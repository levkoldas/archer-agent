import { and, eq, sql } from "drizzle-orm";
import { db } from "../client.js";
import * as schema from "../schema/index.js";

const order = schema.watchlistSymbolOrder;
// Retain PostgreSQL's microseconds rather than round-tripping a JS Date.
const revision = sql<string>`(extract(epoch from ${order.updatedAt}) * 1000000)::bigint::text`;

export async function getWatchlistSymbolOrder(userId: string, watchlistId: string) {
  const [row] = await db
    .select({ keys: order.symbolOrder, revision })
    .from(order)
    .where(and(eq(order.userId, userId), eq(order.watchlistId, watchlistId)));
  return row ?? { keys: [], revision: null };
}

export async function saveWatchlistSymbolOrder(
  userId: string,
  watchlistId: string,
  keys: string[],
  expectedRevision: string | null,
): Promise<boolean> {
  const rows = expectedRevision === null
    ? await db.insert(order)
      .values({ userId, watchlistId, symbolOrder: keys })
      .onConflictDoNothing({ target: [order.userId, order.watchlistId] })
      .returning({ watchlistId: order.watchlistId })
    : await db.update(order)
      .set({ symbolOrder: keys, updatedAt: sql`greatest(clock_timestamp(), ${order.updatedAt} + interval '1 microsecond')` })
      .where(and(eq(order.userId, userId), eq(order.watchlistId, watchlistId), eq(revision, expectedRevision)))
      .returning({ watchlistId: order.watchlistId });
  return rows.length > 0;
}

export async function removeWatchlistSymbolFromOrder(userId: string, watchlistId: string, symbol: string): Promise<void> {
  // Even a removal before the first reorder invalidates a concurrent save.
  await db.insert(order)
    .values({ userId, watchlistId, symbolOrder: [] })
    .onConflictDoUpdate({
      target: [order.userId, order.watchlistId],
      set: {
        symbolOrder: sql`${order.symbolOrder} - ${symbol}::text`,
        updatedAt: sql`greatest(clock_timestamp(), ${order.updatedAt} + interval '1 microsecond')`,
      },
    });
}

/** Ignore stale and duplicate order entries; append newly discovered assets. */
export function mergeWatchlistItemOrder<T extends { key: string; symbol: string }>(items: T[], keys: string[]): T[] {
  const remaining = new Map(items.map((item) => [item.key, item]));
  const ordered: T[] = [];
  for (const key of keys) {
    const item = remaining.get(key);
    if (item) {
      ordered.push(item);
      remaining.delete(key);
    }
  }
  ordered.push(...[...remaining.values()].sort((a, b) => a.symbol.localeCompare(b.symbol) || a.key.localeCompare(b.key)));
  return ordered;
}
