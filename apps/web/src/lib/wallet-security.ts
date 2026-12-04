import "server-only";

import { randomBytes } from "node:crypto";
import { and, asc, eq, gt, ne, sql } from "drizzle-orm";
import { appendAuditEventTx, db, schema, withUserLock, writeNotification } from "@robinhood-agent/db";
import { getEnv } from "@robinhood-agent/config";
import { buildSiweMessage, isSupportedWalletChain, walletChainName } from "@robinhood-agent/auth/wallet";
import { toChecksumEthereumAddress, verifyEthereumMessage } from "@robinhood-agent/auth/server";
import { nonWalletSignInMethods } from "./account-security";

const challengeTtlMs = 5 * 60 * 1000;

type WalletSecurityErrorCode =
  | "wallet_not_found"
  | "wallet_already_linked"
  | "wallet_owned_elsewhere"
  | "wallet_challenge_invalid"
  | "wallet_signature_invalid"
  | "wallet_last_auth_method";

export class WalletSecurityError extends Error {
  constructor(
    readonly code: WalletSecurityErrorCode,
    readonly status: 400 | 404 | 409,
  ) {
    super(code);
    this.name = "WalletSecurityError";
  }
}

type WalletView = {
  address: string;
  primary: boolean;
  chainIds: number[];
  chains: string[];
  createdAt: Date;
};

async function listUserWallets(userId: string): Promise<WalletView[]> {
  const rows = await db
    .select({
      address: schema.walletAddress.address,
      chainId: schema.walletAddress.chainId,
      isPrimary: schema.walletAddress.isPrimary,
      createdAt: schema.walletAddress.createdAt,
    })
    .from(schema.walletAddress)
    .where(eq(schema.walletAddress.userId, userId))
    .orderBy(asc(schema.walletAddress.createdAt));

  const grouped = new Map<string, WalletView>();
  for (const row of rows) {
    const key = row.address.toLowerCase();
    const existing = grouped.get(key);
    if (existing) {
      if (!existing.chainIds.includes(row.chainId)) existing.chainIds.push(row.chainId);
      existing.primary ||= row.isPrimary;
      if (row.createdAt < existing.createdAt) existing.createdAt = row.createdAt;
      continue;
    }
    grouped.set(key, {
      address: row.address,
      primary: row.isPrimary,
      chainIds: [row.chainId],
      chains: [],
      createdAt: row.createdAt,
    });
  }

  return Array.from(grouped.values()).map((wallet) => {
    const chainIds = [...wallet.chainIds].sort((a, b) => a - b);
    return { ...wallet, chainIds, chains: chainIds.map(walletChainName) };
  });
}

export async function userAuthenticationMethods(userId: string) {
  const [methods, wallets] = await Promise.all([nonWalletSignInMethods(db, userId), listUserWallets(userId)]);
  return { ...methods, wallets };
}

export async function createWalletLinkChallenge(input: { userId: string; address: string; chainId: number }) {
  if (!isSupportedWalletChain(input.chainId)) throw new WalletSecurityError("wallet_challenge_invalid", 400);
  let address: string;
  try {
    address = toChecksumEthereumAddress(input.address);
  } catch {
    throw new WalletSecurityError("wallet_challenge_invalid", 400);
  }

  const exactIdentity = await db
    .select({ userId: schema.walletAddress.userId })
    .from(schema.walletAddress)
    .where(
      and(
        sql`lower(${schema.walletAddress.address}) = lower(${address})`,
        eq(schema.walletAddress.chainId, input.chainId),
      ),
    )
    .limit(1);
  if (exactIdentity[0]?.userId && exactIdentity[0].userId !== input.userId) {
    throw new WalletSecurityError("wallet_owned_elsewhere", 409);
  }
  if (exactIdentity[0]?.userId === input.userId) throw new WalletSecurityError("wallet_already_linked", 409);

  const env = getEnv();
  const origin = new URL(env.APP_ORIGIN).origin;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + challengeTtlMs);
  const nonce = randomBytes(18).toString("hex");
  const message = buildSiweMessage({
    domain: new URL(env.APP_ORIGIN).host,
    address,
    uri: `${origin}/settings`,
    chainId: input.chainId,
    nonce,
    issuedAt: now.toISOString(),
    expirationTime: expiresAt.toISOString(),
    appName: env.APP_NAME,
    purpose: "link",
    resource: `${origin}/settings`,
  });

  const [challenge] = await db
    .insert(schema.walletLinkChallenge)
    .values({
      userId: input.userId,
      nonce,
      address,
      chainId: input.chainId,
      message,
      expiresAt,
    })
    .returning({ id: schema.walletLinkChallenge.id });
  if (!challenge) throw new WalletSecurityError("wallet_challenge_invalid", 400);

  return { id: challenge.id, address, chainId: input.chainId, message, expiresAt };
}

export async function verifyAndLinkWallet(input: {
  userId: string;
  challengeId: string;
  signature: string;
  ipHash?: string;
}) {
  const now = new Date();
  const [challenge] = await db
    .update(schema.walletLinkChallenge)
    .set({ consumedAt: now })
    .where(
      and(
        eq(schema.walletLinkChallenge.id, input.challengeId),
        eq(schema.walletLinkChallenge.userId, input.userId),
        sql`${schema.walletLinkChallenge.consumedAt} is null`,
        gt(schema.walletLinkChallenge.expiresAt, now),
      ),
    )
    .returning({
      address: schema.walletLinkChallenge.address,
      chainId: schema.walletLinkChallenge.chainId,
      message: schema.walletLinkChallenge.message,
    });
  if (!challenge) throw new WalletSecurityError("wallet_challenge_invalid", 400);

  const valid = await verifyEthereumMessage({
    message: challenge.message,
    signature: input.signature,
    address: challenge.address,
    chainId: challenge.chainId,
  });
  if (!valid) throw new WalletSecurityError("wallet_signature_invalid", 400);

  await withUserLock(input.userId, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(lower(${challenge.address}) || ':' || ${challenge.chainId}::text, 0))`,
    );
    const exactIdentity = await tx
      .select({ userId: schema.walletAddress.userId })
      .from(schema.walletAddress)
      .where(
        and(
          sql`lower(${schema.walletAddress.address}) = lower(${challenge.address})`,
          eq(schema.walletAddress.chainId, challenge.chainId),
        ),
      )
      .limit(1);
    if (exactIdentity[0]?.userId && exactIdentity[0].userId !== input.userId) {
      throw new WalletSecurityError("wallet_owned_elsewhere", 409);
    }

    const accountId = `${challenge.address}:${challenge.chainId}`;
    const existingAccountIdentity = await tx
      .select({ userId: schema.account.userId })
      .from(schema.account)
      .where(and(eq(schema.account.providerId, "siwe"), eq(schema.account.accountId, accountId)))
      .limit(1);
    if (existingAccountIdentity[0]?.userId && existingAccountIdentity[0].userId !== input.userId) {
      throw new WalletSecurityError("wallet_owned_elsewhere", 409);
    }

    const currentWallets = await tx
      .select({ id: schema.walletAddress.id })
      .from(schema.walletAddress)
      .where(eq(schema.walletAddress.userId, input.userId));
    const exactExists = exactIdentity[0]?.userId === input.userId;

    if (!exactExists) {
      await tx
        .insert(schema.walletAddress)
        .values({
          userId: input.userId,
          address: challenge.address,
          chainId: challenge.chainId,
          isPrimary: currentWallets.length === 0,
        })
        .onConflictDoNothing();

      // The Better Auth SIWE sign-in path does not take this application's
      // advisory lock. Re-read after a conflict so an auth/link race cannot
      // attach a wallet identity owned by a different user.
      const [linkedWalletIdentity] = await tx
        .select({ userId: schema.walletAddress.userId })
        .from(schema.walletAddress)
        .where(
          and(
            sql`lower(${schema.walletAddress.address}) = lower(${challenge.address})`,
            eq(schema.walletAddress.chainId, challenge.chainId),
          ),
        )
        .limit(1);
      if (!linkedWalletIdentity || linkedWalletIdentity.userId !== input.userId) {
        throw new WalletSecurityError("wallet_owned_elsewhere", 409);
      }
    }

    if (!existingAccountIdentity[0]) {
      await tx
        .insert(schema.account)
        .values({
          userId: input.userId,
          providerId: "siwe",
          accountId,
        })
        .onConflictDoNothing({ target: [schema.account.providerId, schema.account.accountId] });

      // Better Auth SIWE sign-in can race this application-owned link flow.
      // Re-read the authoritative provider identity after the insert attempt so
      // a conflicting user can never be hidden by ON CONFLICT DO NOTHING.
      const [linkedAccountIdentity] = await tx
        .select({ userId: schema.account.userId })
        .from(schema.account)
        .where(and(eq(schema.account.providerId, "siwe"), eq(schema.account.accountId, accountId)))
        .limit(1);
      if (!linkedAccountIdentity || linkedAccountIdentity.userId !== input.userId) {
        throw new WalletSecurityError("wallet_owned_elsewhere", 409);
      }
    }

    await appendAuditEventTx(tx, {
      userId: input.userId,
      actorType: "user",
      eventType: "security.wallet_linked",
      entityType: "wallet",
      summary: `Wallet linked on ${walletChainName(challenge.chainId)}`,
      metadata: {
        chainId: challenge.chainId,
        addressSuffix: challenge.address.slice(-6),
        ...(input.ipHash ? { ipHash: input.ipHash } : {}),
      },
    });
    if (!exactExists || !existingAccountIdentity[0]) await writeNotification(tx, input.userId, "wallet_linked");
  });

  return listUserWallets(input.userId);
}

export async function setPrimaryWallet(userId: string, addressInput: string) {
  let address: string;
  try {
    address = toChecksumEthereumAddress(addressInput);
  } catch {
    throw new WalletSecurityError("wallet_not_found", 404);
  }

  await withUserLock(userId, async (tx) => {
    const target = await tx
      .select({ id: schema.walletAddress.id })
      .from(schema.walletAddress)
      .where(
        and(eq(schema.walletAddress.userId, userId), sql`lower(${schema.walletAddress.address}) = lower(${address})`),
      )
      .orderBy(asc(schema.walletAddress.createdAt))
      .limit(1);
    if (!target[0]) throw new WalletSecurityError("wallet_not_found", 404);

    await tx.update(schema.walletAddress).set({ isPrimary: false }).where(eq(schema.walletAddress.userId, userId));
    await tx.update(schema.walletAddress).set({ isPrimary: true }).where(eq(schema.walletAddress.id, target[0].id));
    await appendAuditEventTx(tx, {
      userId,
      actorType: "user",
      eventType: "security.wallet_primary_changed",
      entityType: "wallet",
      summary: "Primary wallet changed",
      metadata: { addressSuffix: address.slice(-6) },
    });
  });
  return listUserWallets(userId);
}

export async function unlinkWallet(input: {
  userId: string;
  currentSessionId?: string;
  address: string;
  ipHash?: string;
}) {
  let address: string;
  try {
    address = toChecksumEthereumAddress(input.address);
  } catch {
    throw new WalletSecurityError("wallet_not_found", 404);
  }

  await withUserLock(input.userId, async (tx) => {
    const targetRows = await tx
      .select({
        id: schema.walletAddress.id,
        address: schema.walletAddress.address,
        chainId: schema.walletAddress.chainId,
        isPrimary: schema.walletAddress.isPrimary,
      })
      .from(schema.walletAddress)
      .where(
        and(
          eq(schema.walletAddress.userId, input.userId),
          sql`lower(${schema.walletAddress.address}) = lower(${address})`,
        ),
      );
    if (targetRows.length === 0) throw new WalletSecurityError("wallet_not_found", 404);

    const [otherWalletRows, methods] = await Promise.all([
      tx
        .select({ address: schema.walletAddress.address, id: schema.walletAddress.id })
        .from(schema.walletAddress)
        .where(
          and(
            eq(schema.walletAddress.userId, input.userId),
            sql`lower(${schema.walletAddress.address}) <> lower(${address})`,
          ),
        )
        .orderBy(asc(schema.walletAddress.createdAt)),
      nonWalletSignInMethods(tx, input.userId),
    ]);
    if (otherWalletRows.length === 0 && !methods.hasCredential && !methods.hasPasskey) {
      throw new WalletSecurityError("wallet_last_auth_method", 409);
    }

    await tx
      .delete(schema.account)
      .where(
        and(
          eq(schema.account.userId, input.userId),
          eq(schema.account.providerId, "siwe"),
          sql`lower(split_part(${schema.account.accountId}, ':', 1)) = lower(${address})`,
        ),
      );
    await tx
      .delete(schema.walletAddress)
      .where(
        and(
          eq(schema.walletAddress.userId, input.userId),
          sql`lower(${schema.walletAddress.address}) = lower(${address})`,
        ),
      );

    if (targetRows.some((row) => row.isPrimary) && otherWalletRows[0]) {
      await tx
        .update(schema.walletAddress)
        .set({ isPrimary: true })
        .where(eq(schema.walletAddress.id, otherWalletRows[0].id));
    }

    if (input.currentSessionId) {
      await tx
        .delete(schema.session)
        .where(and(eq(schema.session.userId, input.userId), ne(schema.session.id, input.currentSessionId)));
    }

    await appendAuditEventTx(tx, {
      userId: input.userId,
      actorType: "user",
      eventType: "security.wallet_unlinked",
      entityType: "wallet",
      summary: "Wallet unlinked",
      metadata: {
        addressSuffix: address.slice(-6),
        chains: targetRows.map((row) => row.chainId),
        ...(input.ipHash ? { ipHash: input.ipHash } : {}),
      },
    });
    await writeNotification(tx, input.userId, "wallet_unlinked");
  });

  return listUserWallets(input.userId);
}

/** Best-effort cleanup keeps consumed/expired challenge rows bounded. */
export async function cleanupWalletLinkChallenges(userId: string): Promise<void> {
  const cutoff = new Date(Date.now() - challengeTtlMs);
  await db
    .delete(schema.walletLinkChallenge)
    .where(
      and(
        eq(schema.walletLinkChallenge.userId, userId),
        sql`(${schema.walletLinkChallenge.expiresAt} < now() or ${schema.walletLinkChallenge.consumedAt} < ${cutoff})`,
      ),
    );
}
