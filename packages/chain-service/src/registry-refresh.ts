/**
 * Protocol registry refresh (§8, §42). Scheduled pipeline that synchronizes
 * Stock Token deployments and protocol contracts into the database registries,
 * persisting provenance.
 *
 * RHJ `/assets` provides the canonical Stock Token deployments.
 *
 * Mutation adapters fail closed when a required deployment becomes
 * unverified/quarantined.
 */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, schema, type Transaction } from "@robinhood-agent/db";
import {
  robinhoodChainNetwork,
  verifyContractRegistry,
  refreshStockTokenRegistry,
  type StockToken,
} from "@robinhood-agent/robinhood-chain";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "chain-registry-refresh" });

function validTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

interface RegistryRefreshResult {
  contractsVerified: number;
  contractsQuarantined: number;
  tokensSynced: number;
}

async function persistRhjDeployments(
  tx: Transaction,
  chainId: number,
  tokens: StockToken[],
  observedAt: string,
): Promise<number> {
  const registry = schema.chainTokenRegistryEntry;
  const candidates = tokens.flatMap((token) => {
    const deployment = token.deployments.find((item) => item.chainId === chainId);
    if (!deployment) return [];
    return [{
      chainId,
      address: deployment.address,
      standard: "erc20",
      symbol: token.symbol,
      name: token.name,
      decimals: 18,
      sourceType: "rhj",
      sourceId: token.uid,
      robinhoodUid: token.uid,
      isin: token.isin ?? null,
      sourceVersion: token.sourceVersion ?? null,
      sourceGeneratedAt: validTimestamp(token.sourceGeneratedAt),
      currentMultiplier: token.currentMultiplier?.toFixed() ?? null,
      pendingMultiplier: token.pendingMultiplier?.toFixed() ?? null,
      pendingMultiplierEffectiveAt: validTimestamp(token.pendingMultiplierEffectiveAt),
      assetStatus: deployment.verification === "mismatch" ? "quarantined" : token.status,
      metadata: {
        verified: deployment.verified,
        verification: deployment.verification,
        ...(deployment.verification === "mismatch" ? { providerStatus: token.status } : {}),
        ...(token.isin ? { isin: token.isin } : {}),
        ...(token.sourceVersion ? { sourceVersion: token.sourceVersion } : {}),
        ...(token.logo ? { logoUrl: token.logo } : {}),
      },
      lastRefreshedAt: sql`${observedAt}::timestamptz`,
    }];
  });
  if (candidates.length === 0) return 0;

  const current = await tx.select({
    id: registry.id,
    address: registry.address,
    status: registry.assetStatus,
    uid: registry.robinhoodUid,
    source: registry.sourceType,
    newer: sql<boolean>`${registry.lastRefreshedAt} >= ${observedAt}::timestamptz`,
  }).from(registry).where(and(
    eq(registry.chainId, chainId),
    or(
      eq(registry.sourceType, "rhj"),
      inArray(sql<string>`lower(${registry.address})`, candidates.map((row) => row.address.toLowerCase())),
    ),
  ));
  const byUid = new Map<string, typeof current>();
  const byAddress = new Map<string, typeof current>();
  for (const row of current) {
    const uid = row.uid?.toLowerCase();
    const address = row.address.toLowerCase();
    const sameAddress = byAddress.get(address);
    if (sameAddress) sameAddress.push(row);
    else byAddress.set(address, [row]);
    if (row.source !== "rhj") continue;
    if (row.newer) throw new Error(`Newer RHJ registry refresh already persisted on chain ${chainId}`);
    if (!uid) continue;
    const sameUid = byUid.get(uid);
    if (sameUid) sameUid.push(row);
    else byUid.set(uid, [row]);
  }

  const admitted: typeof candidates = [];
  for (const row of candidates) {
    const sameAddress = byAddress.get(row.address.toLowerCase());
    // RHJ cannot overwrite another registry source's identity or provenance.
    if (sameAddress?.some((old) => old.source !== "rhj")) continue;
    if (!row.metadata.verified) {
      if (sameAddress?.some((old) => old.uid?.toLowerCase() !== row.robinhoodUid)) continue;
      const sameUid = byUid.get(row.robinhoodUid);
      const sameBinding = sameUid?.find((old) => old.address === row.address && old.status !== "superseded");
      // An unverified listing cannot replace an existing binding.
      if (sameUid && !sameBinding) continue;
      // A later RPC outage is not evidence that a known mismatch resolved.
      if (sameBinding?.status === "quarantined" && row.assetStatus === "active") {
        row.assetStatus = "quarantined";
        row.metadata.providerStatus = "active";
      }
    }
    admitted.push(row);
  }
  if (admitted.length === 0) return 0;

  const written = await tx.insert(registry).values(admitted).onConflictDoUpdate({
    target: [registry.chainId, registry.address],
    setWhere: eq(registry.sourceType, "rhj"),
    set: {
      symbol: sql.raw("excluded.symbol"),
      name: sql.raw("excluded.name"),
      sourceId: sql.raw("excluded.source_id"),
      robinhoodUid: sql.raw("excluded.robinhood_uid"),
      isin: sql.raw("excluded.isin"),
      sourceVersion: sql.raw("excluded.source_version"),
      sourceGeneratedAt: sql.raw("excluded.source_generated_at"),
      currentMultiplier: sql.raw("excluded.current_multiplier"),
      pendingMultiplier: sql.raw("excluded.pending_multiplier"),
      pendingMultiplierEffectiveAt: sql.raw("excluded.pending_multiplier_effective_at"),
      assetStatus: sql.raw("excluded.asset_status"),
      metadata: sql.raw("excluded.metadata"),
      lastRefreshedAt: sql.raw("excluded.last_refreshed_at"),
    },
  }).returning({ address: registry.address });

  const writtenAddresses = new Set(written.map((row) => row.address));
  const retiredIds: string[] = [];
  for (const row of admitted) {
    if (!row.metadata.verified || !writtenAddresses.has(row.address)) continue;
    // RHJ documents one deployment per chain for each UID, not that every
    // response is exhaustive. Retire only addresses displaced by an admitted,
    // verified replacement, and protect all addresses written in this refresh.
    for (const old of byUid.get(row.robinhoodUid) ?? []) {
      if (old.status !== "superseded" && !writtenAddresses.has(old.address)) retiredIds.push(old.id);
    }
  }
  if (retiredIds.length > 0) {
    await tx.update(registry).set({ assetStatus: "superseded" }).where(inArray(registry.id, retiredIds));
  }
  return written.length;
}

/** Refresh the onchain contract registry + Stock Token registry (§42). */
export async function refreshChainContractsAndTokens(): Promise<RegistryRefreshResult> {
  const network = robinhoodChainNetwork();
  // Use the database clock so refreshes from different processes are ordered;
  // the timestamp precedes all upstream work, not the eventual commit.
  const { rows: [observation] } = await db.execute<{ startedAt: string }>(
    sql`select clock_timestamp()::text as "startedAt"`,
  );
  if (!observation) throw new Error("RHJ registry observation timestamp unavailable");
  const { verified, quarantined } = await verifyContractRegistry(network);
  const tokens = await refreshStockTokenRegistry(network, { verifyOnchain: true });

  // Several protocols share deployments (Permit2, launch components, etc.).
  // A bulk ON CONFLICT update cannot target the same row twice. Collapse
  // aliases at the persistence boundary while retaining every verification
  // result above and applying quarantines below, after all verified writes.
  const verifiedContracts = [...new Map(
    verified.map((entry) => [`${entry.chainId}:${entry.address.toLowerCase()}`, entry] as const),
  ).values()];

  const now = new Date();
  const tokensSynced = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rhj-registry-refresh:${network.id}`}, 0))`);
    const synced = await persistRhjDeployments(tx, network.id, tokens, observation.startedAt);
    if (verifiedContracts.length > 0) {
      await tx
        .insert(schema.chainContractRegistryEntry)
        .values(
          verifiedContracts.map((entry) => ({
            chainId: entry.chainId,
            address: entry.address,
            protocol: entry.protocol,
            contractName: entry.contractName,
            proxyType: entry.expectedProxyType,
            implementationAddress: entry.expectedImplementation,
            bytecodeHash: entry.observedCodeHash ?? null,
            verified: true,
            status: "verified" as const,
            sourceUrl: entry.source,
            lastVerifiedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [schema.chainContractRegistryEntry.chainId, schema.chainContractRegistryEntry.address],
          set: {
            protocol: sql.raw("excluded.protocol"),
            contractName: sql.raw("excluded.contract_name"),
            proxyType: sql.raw("excluded.proxy_type"),
            implementationAddress: sql.raw("excluded.implementation_address"),
            bytecodeHash: sql.raw("excluded.bytecode_hash"),
            verified: sql.raw("excluded.verified"),
            status: sql.raw("excluded.status"),
            lastVerifiedAt: now,
          },
        });
    }
    for (const entry of quarantined) {
      await tx
        .update(schema.chainContractRegistryEntry)
        .set({ verified: false, status: "quarantined", lastVerifiedAt: now })
        .where(
          sql`${schema.chainContractRegistryEntry.chainId} = ${entry.chainId} and lower(${schema.chainContractRegistryEntry.address}) = lower(${entry.address})`,
        );
    }

    return synced;
  });

  log.info(
    { contractsVerified: verified.length, contractsQuarantined: quarantined.length, tokensSynced },
    "chain registries refreshed",
  );
  return {
    contractsVerified: verified.length,
    contractsQuarantined: quarantined.length,
    tokensSynced,
  };
}
