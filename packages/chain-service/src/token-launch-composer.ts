import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import type { ExecutionPlan } from "@robinhood-agent/chain";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_PROTOCOL,
  buildTokenLaunchComposer,
  robinhoodChainNetwork,
  tokenLaunchComposerInputSchema,
  type TokenLaunchComposerInput,
} from "@robinhood-agent/robinhood-chain";
import { Conflict } from "@robinhood-agent/shared";
import { getAddress } from "viem";
import { resolveExternalWalletExecutionAccount } from "./capability.js";
import { createChainActionIntentInTransaction, prepareChainAction } from "./intents.js";
import { currentChainPolicy } from "./policy.js";

export type PreparedTokenLaunchComposer = {
  intentId: string;
  status: string;
  digest: string | null;
  launcher: string;
  valueWei: string;
  callCount: number;
};

export async function prepareTokenLaunchComposer(
  userId: string,
  rawInput: TokenLaunchComposerInput,
): Promise<PreparedTokenLaunchComposer> {
  const input = tokenLaunchComposerInputSchema.parse(rawInput);
  const policy = await currentChainPolicy(userId);
  if (!policy.mainnetEnabled) {
    throw new Conflict("Robinhood Chain mainnet actions are disabled by your chain policy");
  }
  const executionAccount = await resolveExternalWalletExecutionAccount(userId, TOKEN_LAUNCH_CHAIN_ID);
  if (!executionAccount) throw new Conflict("No external Robinhood Chain wallet is linked");
  const wallet = getAddress(executionAccount.address);
  const build = buildTokenLaunchComposer(input);
  const plan: ExecutionPlan = {
    type: "transaction",
    chainId: TOKEN_LAUNCH_CHAIN_ID,
    from: wallet,
    to: build.launcher,
    value: build.value,
    data: build.data,
  };
  const idempotencyKey = `token-launch-composer:${input.clientRequestId}`;
  const intent = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${idempotencyKey}, 0))`);
    const existing = (await tx.select().from(schema.chainActionIntent).where(and(
      eq(schema.chainActionIntent.userId, userId),
      eq(schema.chainActionIntent.clientIdempotencyKey, idempotencyKey),
    )).limit(1))[0];
    if (existing) return existing;
    return createChainActionIntentInTransaction(tx, userId, {
      chainId: TOKEN_LAUNCH_CHAIN_ID,
      executionAccountId: executionAccount.id,
      actionClass: "token_launch",
      kind: "liquidity_launcher_multicall",
      protocol: TOKEN_LAUNCH_PROTOCOL,
      target: build.launcher,
      plan,
      quote: {
        provider: "user_configured_liquidity_launcher",
        payload: {
          launcher: build.launcher,
          valueWei: build.value.toString(),
          calls: build.summaries,
          nestedCallHashes: build.nestedCalls.map((call) => call.slice(0, 10)),
          userAcknowledgedUnverifiedTargets: true,
        },
      },
      source: "direct_ui",
      clientIdempotencyKey: idempotencyKey,
      originSurface: "launchpad_protocol_composer",
      originMetadata: {
        launcher: build.launcher,
        valueWei: build.value.toString(),
        callCount: build.nestedCalls.length,
        calls: build.summaries,
        userAcknowledgedUnverifiedTargets: true,
      },
    });
  });
  const prepared = await prepareChainAction(userId, intent.id, {
    network: robinhoodChainNetwork(),
    executionAccountAddress: wallet,
  });
  return {
    intentId: intent.id,
    status: prepared.status,
    digest: prepared.digest ?? null,
    launcher: build.launcher,
    valueWei: build.value.toString(),
    callCount: build.nestedCalls.length,
  };
}
