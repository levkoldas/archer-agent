/**
 * Stock Token market-data persistence (§53, §16). PostgreSQL is the durable
 * source of truth for the Stock Token market pipeline; Valkey only accelerates
 * reads. SQL/data-layer behavior lives here — never in the worker processor or
 * the UI. The worker writes; the BFF reads (optionally through Valkey).
 */
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "../client.js";
import * as schema from "../schema/index.js";

export const STOCK_TOKEN_CHAIN_ID = 4663;

// ---------------------------------------------------------------------------
// Registry reads
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// RHJ live-quote universe (§16). The RHJ sampler universe is the canonical
// `rhj` registry independently of oracle-feed status: `getActiveStockTokens-
// WithOracles()` couples the symbol universe to Chainlink/Blockscout oracle
// availability, which is exactly the coupling the RHJ price pipeline must
// avoid. These reads are used by the worker sampler and the `/prices` BFF.
// ---------------------------------------------------------------------------

export interface ActiveRhjStockToken {
  symbol: string;
  name: string;
  tokenAddress: string;
  currentMultiplier: string | null;
  logoUrl: string | null;
  /** Canonical Robinhood RHJ asset UID (stable across chain deployments). */
  uid: string | null;
}

/**
 * Every active canonical RHJ Stock Token on the chain — the RHJ price
 * universe. Filters `chain_token_registry` on `source_type = 'rhj'`,
 * `asset_status = 'active'` and a non-null symbol; oracle-feed status is
 * intentionally not consulted.
 */
export async function listActiveRhjStockTokens(chainId: number): Promise<ActiveRhjStockToken[]> {
  const token = schema.chainTokenRegistryEntry;
  const rows = await db
    .select({
      tokenAddress: token.address,
      symbol: token.symbol,
      name: token.name,
      currentMultiplier: token.currentMultiplier,
      uid: token.robinhoodUid,
      logoUrl: sql<string | null>`${token.metadata}->>'logoUrl'`,
    })
    .from(token)
    .where(
      and(
        eq(token.chainId, chainId),
        eq(token.sourceType, "rhj"),
        eq(token.assetStatus, "active"),
        sql`${token.symbol} is not null`,
      ),
    )
    .orderBy(asc(token.symbol));
  return rows.map((row) => ({
    tokenAddress: row.tokenAddress,
    symbol: row.symbol as string,
    name: row.name ?? row.symbol ?? row.tokenAddress,
    currentMultiplier: row.currentMultiplier,
    logoUrl: row.logoUrl ?? null,
    uid: row.uid ?? null,
  }));
}

async function resolveRhjStockToken(chainId: number, match: SQL): Promise<ActiveRhjStockToken | null> {
  const token = schema.chainTokenRegistryEntry;
  const rows = await db
    .select({
      tokenAddress: token.address,
      symbol: token.symbol,
      name: token.name,
      currentMultiplier: token.currentMultiplier,
      uid: token.robinhoodUid,
      logoUrl: sql<string | null>`${token.metadata}->>'logoUrl'`,
    })
    .from(token)
    .where(
      and(
        eq(token.chainId, chainId),
        eq(token.sourceType, "rhj"),
        eq(token.assetStatus, "active"),
        match,
      ),
    )
    .limit(2);
  const row = rows[0];
  const value: ActiveRhjStockToken | null =
    rows.length !== 1 || !row?.symbol
      ? null
      : {
          tokenAddress: row.tokenAddress,
          symbol: row.symbol,
          name: row.name ?? row.symbol,
          currentMultiplier: row.currentMultiplier,
          logoUrl: row.logoUrl ?? null,
          uid: row.uid ?? null,
        };
  return value;
}

/** Reject ambiguous symbols instead of arbitrarily choosing a deployment. */
export function resolveRhjStockTokenBySymbol(chainId: number, symbol: string) {
  return resolveRhjStockToken(chainId, sql`lower(${schema.chainTokenRegistryEntry.symbol}) = lower(${symbol})`);
}

/** Stable-address lookup; casing does not distinguish EVM deployments. */
export function resolveRhjStockTokenByAddress(chainId: number, address: string) {
  return resolveRhjStockToken(chainId, sql`lower(${schema.chainTokenRegistryEntry.address}) = lower(${address})`);
}

/** The provider UID is a bytes32 value; hex letter casing is not identity. */
export function resolveRhjStockTokenByUid(chainId: number, uid: string) {
  return resolveRhjStockToken(chainId, sql`lower(${schema.chainTokenRegistryEntry.robinhoodUid}) = lower(${uid})`);
}

// ---------------------------------------------------------------------------
// Oracle registry sync (§8.2, §10)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Live sampler writes (§25)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// BFF reads (§36-§40)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Backfill checkpoints (§33)
// ---------------------------------------------------------------------------
