import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";

type ExecutionCapabilityState =
  | "wallet_signature_required"
  | "delegated_session_unavailable"
  | "no_execution_wallet";

interface ExecutionCapability {
  state: ExecutionCapabilityState;
  walletAddress?: string;
  executionAccountId?: string;
  executionMode?: "external_wallet";
  reason?: string;
}

export type ExternalWalletExecutionAccount = {
  id: string;
  address: string;
  chainId: number;
  mode: "external_wallet";
};

/** Resolve only a user-controlled external wallet; delegated/server signers are excluded. */
export async function resolveExternalWalletExecutionAccount(
  userId: string,
  chainId: number,
): Promise<ExternalWalletExecutionAccount | null> {
  const [account] = await db
    .select({
      id: schema.chainExecutionAccount.id,
      address: schema.chainExecutionAccount.address,
      chainId: schema.chainExecutionAccount.chainId,
      mode: schema.chainExecutionAccount.mode,
    })
    .from(schema.chainExecutionAccount)
    .where(
      and(
        eq(schema.chainExecutionAccount.userId, userId),
        eq(schema.chainExecutionAccount.chainId, chainId),
        eq(schema.chainExecutionAccount.mode, "external_wallet"),
        eq(schema.chainExecutionAccount.status, "active"),
      ),
    )
    .orderBy(desc(schema.chainExecutionAccount.updatedAt))
    .limit(1);
  if (!account || account.mode !== "external_wallet") return null;
  return { ...account, mode: "external_wallet" };
}

/** A stored session is not proof of authority. Only user-signed wallets can execute. */
export async function resolveExecutionCapability(userId: string, chainId: number): Promise<ExecutionCapability> {
  const account = schema.chainExecutionAccount;
  const [candidate] = await db
    .select({ id: account.id, address: account.address, mode: account.mode })
    .from(account)
    .where(and(
      eq(account.userId, userId),
      eq(account.chainId, chainId),
      eq(account.status, "active"),
      inArray(account.mode, ["external_wallet", "delegated_session", "smart_account"]),
    ))
    .orderBy(desc(sql`${account.mode} = 'external_wallet'`), desc(account.updatedAt))
    .limit(1);
  if (!candidate) {
    return { state: "no_execution_wallet", reason: "No execution account is linked for this chain." };
  }
  if (candidate.mode !== "external_wallet") {
    return { state: "delegated_session_unavailable", reason: "Delegated wallet execution is unavailable." };
  }
  return {
    state: "wallet_signature_required",
    walletAddress: candidate.address,
    executionAccountId: candidate.id,
    executionMode: "external_wallet",
  };
}
