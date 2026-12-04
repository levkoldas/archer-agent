import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { db } from "./client.js";
import type * as schema from "./schema/index.js";

export type Transaction = Parameters<Parameters<NodePgDatabase<typeof schema>["transaction"]>[0]>[0];

/**
 * Run a callback inside a transaction with a bounded
 * statement timeout for user requests (§14.7).
 */
export async function withTransaction<T>(
  callback: (tx: Transaction) => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<T> {
  return db.transaction(async (tx) => {
    // PostgreSQL SET accepts one parameter at a time. set_config applies
    // both settings in one round trip; true keeps them transaction-local.
    await tx.execute(
      sql`select set_config('lock_timeout', '5s', true), set_config('statement_timeout', ${String(options.timeoutMs ?? 30_000)}, true)`,
    );
    return callback(tx);
  });
}

/** Per-user serialization for trading-policy and intent operations. */
export async function withUserLock<T>(userId: string, callback: (tx: Transaction) => Promise<T>): Promise<T> {
  return withTransaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
    return callback(tx);
  });
}
