import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { Conflict, NotFound } from "@robinhood-agent/shared";

export type TokenLaunchRow = typeof schema.tokenLaunch.$inferSelect;
export type TokenLaunchStatus = TokenLaunchRow["status"];
type Db = typeof db;
export type TokenLaunchTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

const transitions: Record<TokenLaunchStatus, ReadonlySet<TokenLaunchStatus>> = {
  draft: new Set(["preparing", "cancelled"]),
  preparing: new Set(["awaiting_confirmation", "preparation_blocked", "simulation_failed", "cancelled"]),
  awaiting_confirmation: new Set(["submitted", "rejected_by_user", "expired", "submission_failed", "cancelled", "preparation_blocked", "dropped", "receipt_mismatch"]),
  submitted: new Set(["confirmed", "submission_failed", "dropped", "replaced", "reverted", "receipt_mismatch", "reorged", "cancelled"]),
  confirmed: new Set(["finalized", "receipt_mismatch", "reorged", "reverted"]),
  finalized: new Set(),
  preparation_blocked: new Set(["preparing", "cancelled"]),
  simulation_failed: new Set(["preparing", "cancelled"]),
  rejected_by_user: new Set(),
  expired: new Set(["preparing", "cancelled"]),
  submission_failed: new Set(["preparing", "cancelled"]),
  dropped: new Set(["preparing", "submitted", "replaced", "receipt_mismatch", "cancelled"]),
  replaced: new Set(),
  reverted: new Set(),
  receipt_mismatch: new Set(),
  reorged: new Set(["submitted", "confirmed", "dropped", "receipt_mismatch", "replaced", "reverted", "cancelled"]),
  cancelled: new Set(),
};

export const TOKEN_LAUNCH_TERMINAL_STATUSES: ReadonlySet<TokenLaunchStatus> = new Set([
  "finalized",
  "rejected_by_user",
  "replaced",
  "reverted",
  "receipt_mismatch",
  "cancelled",
]);

export function tokenLaunchTransitionAllowed(from: TokenLaunchStatus, to: TokenLaunchStatus): boolean {
  return from === to || transitions[from].has(to);
}

export async function transitionTokenLaunchInTransaction(
  tx: TokenLaunchTransaction,
  input: {
    id: string;
    userId: string;
    to: TokenLaunchStatus;
    from?: readonly TokenLaunchStatus[];
    expectedStateVersion?: number;
    reasonCode?: string;
    detail?: Record<string, unknown>;
    patch?: Partial<typeof schema.tokenLaunch.$inferInsert>;
  },
): Promise<TokenLaunchRow> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`token-launch:${input.id}`}, 0))`);
  const current = (
    await tx
      .select()
      .from(schema.tokenLaunch)
      .where(and(eq(schema.tokenLaunch.id, input.id), eq(schema.tokenLaunch.userId, input.userId)))
      .limit(1)
  )[0];
  if (!current) throw new NotFound("Token launch draft was not found");
  if (input.expectedStateVersion !== undefined && current.stateVersion !== input.expectedStateVersion) {
    throw new Conflict("Token launch changed concurrently; reload its current status");
  }
  if (input.from && !input.from.includes(current.status)) throw new Conflict(`Token launch cannot transition from ${current.status}`);
  if (!tokenLaunchTransitionAllowed(current.status, input.to)) throw new Conflict(`Invalid token launch transition: ${current.status} → ${input.to}`);
  if (current.status === input.to && !input.patch) return current;
  const nextVersion = current.stateVersion + 1;
  const [updated] = await tx
    .update(schema.tokenLaunch)
    .set({ ...input.patch, status: input.to, stateVersion: nextVersion, updatedAt: new Date() })
    .where(
      and(
        eq(schema.tokenLaunch.id, current.id),
        eq(schema.tokenLaunch.userId, input.userId),
        eq(schema.tokenLaunch.status, current.status),
        eq(schema.tokenLaunch.stateVersion, current.stateVersion),
      ),
    )
    .returning();
  if (!updated) throw new Conflict("Token launch changed concurrently; reload its current status");
  await tx.insert(schema.tokenLaunchStateEvent).values({
    tokenLaunchId: current.id,
    workspaceId: current.workspaceId,
    fromStatus: current.status,
    toStatus: input.to,
    stateVersion: nextVersion,
    reasonCode: input.reasonCode,
    detail: input.detail,
  });
  await tx.insert(schema.auditEvent).values({
    userId: current.userId,
    actorType: "system",
    eventType: "token_launch.state_changed",
    entityType: "token_launch",
    entityId: current.id,
    metadataRedacted: {
      from: current.status,
      to: input.to,
      stateVersion: nextVersion,
      ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
      ...(input.detail ?? {}),
    },
  });
  return updated;
}

export async function transitionTokenLaunch(
  input: Parameters<typeof transitionTokenLaunchInTransaction>[1],
): Promise<TokenLaunchRow> {
  return db.transaction((tx) => transitionTokenLaunchInTransaction(tx, input));
}
