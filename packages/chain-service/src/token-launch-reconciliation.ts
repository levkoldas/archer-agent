import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { planFromStorage, type ExecutionPlan } from "@robinhood-agent/chain";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_DEPLOYMENT,
  getRobinhoodChainClients,
  reconcileTokenLaunchEvents,
  tokenLaunchStrategySnapshotSchema,
  type ReconciledTokenLaunchEvents,
} from "@robinhood-agent/robinhood-chain";
import { getAddress, TransactionNotFoundError, TransactionReceiptNotFoundError, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { transitionTokenLaunchInTransaction, type TokenLaunchRow, type TokenLaunchTransaction } from "./token-launch-state.js";
import {
  recordTokenLaunchReceiptDurationMetric,
  recordTokenLaunchReceiptMismatchMetric,
  recordTokenLaunchReorgMetric,
  recordTokenLaunchRpcMetric,
} from "./token-launch-telemetry.js";

class LaunchVerificationError extends Error {}
type ObservedTransaction = {
  hash: Hex;
  chainId?: number | undefined;
  from: string;
  to: string | null;
  input: Hex;
  value: bigint;
  nonce: number;
};

async function observedRpc<T>(
  method: Parameters<typeof recordTokenLaunchRpcMetric>[0],
  operation: () => Promise<T>,
): Promise<T> {
  try {
    const result = await operation();
    await recordTokenLaunchRpcMetric(method, "success").catch(() => undefined);
    return result;
  } catch (error) {
    await recordTokenLaunchRpcMetric(method, "failure").catch(() => undefined);
    throw error;
  }
}

export type TokenLaunchReconciliationOutcome = {
  launchId: string;
  status: TokenLaunchRow["status"];
  resolved: boolean;
};

async function loadByPlan(transactionPlanId: string) {
  return db
    .select({ launch: schema.tokenLaunch, intent: schema.chainActionIntent })
    .from(schema.tokenLaunch)
    .innerJoin(schema.chainActionIntent, eq(schema.chainActionIntent.id, schema.tokenLaunch.transactionPlanId))
    .where(eq(schema.tokenLaunch.transactionPlanId, transactionPlanId))
    .limit(1)
    .then((rows) => rows[0]);
}

async function recordCheck(row: TokenLaunchRow, scanThrough?: bigint): Promise<void> {
  const now = new Date();
  await db
    .update(schema.tokenLaunch)
    .set({ lastCheckedAt: now, ...(scanThrough === undefined ? {} : { lastCheckedBlockNumber: scanThrough }), updatedAt: now })
    .where(and(
      eq(schema.tokenLaunch.id, row.id),
      eq(schema.tokenLaunch.stateVersion, row.stateVersion),
      scanThrough === undefined ? undefined : sql`(${schema.tokenLaunch.lastCheckedBlockNumber} is null or ${schema.tokenLaunch.lastCheckedBlockNumber} < ${scanThrough})`,
    ));
}

async function transitionObservedLaunch(
  tx: TokenLaunchTransaction,
  row: TokenLaunchRow,
  input: Omit<Parameters<typeof transitionTokenLaunchInTransaction>[1], "id" | "userId" | "from" | "expectedStateVersion">,
): Promise<TokenLaunchRow> {
  if (row.transactionPlanId) {
    // Wallet-submission acceptance locks the action before its launch.
    await tx.select({ id: schema.chainActionIntent.id }).from(schema.chainActionIntent)
      .where(eq(schema.chainActionIntent.id, row.transactionPlanId)).for("update");
  }
  return transitionTokenLaunchInTransaction(tx, {
    ...input,
    id: row.id,
    userId: row.userId,
    from: [row.status],
    expectedStateVersion: row.stateVersion,
  });
}

async function markReceiptMismatch(
  row: TokenLaunchRow,
  summary: string,
  reason: "transaction" | "events" | "registry" = "transaction",
): Promise<TokenLaunchReconciliationOutcome> {
  await recordTokenLaunchReceiptMismatchMetric(reason).catch(() => undefined);
  const updated = await db.transaction(async (tx) => {
    const mismatched = await transitionObservedLaunch(tx, row, {
      to: "receipt_mismatch",
      reasonCode: "RECEIPT_MISMATCH",
      patch: { errorCode: "RECEIPT_MISMATCH", errorSummary: summary.slice(0, 300), lastCheckedAt: new Date() },
    });
    if (row.transactionPlanId) {
      await tx
        .update(schema.chainActionIntent)
        .set({ status: "failed", errorCode: "token_launch_receipt_mismatch", errorMessage: "Token launch verification failed", updatedAt: new Date() })
        .where(eq(schema.chainActionIntent.id, row.transactionPlanId));
    }
    return mismatched;
  });
  return { launchId: updated.id, status: updated.status, resolved: true };
}

function matchesLaunchPlan(transaction: ObservedTransaction, plan: ExecutionPlan): boolean {
  return (
    plan.type === "transaction" &&
    plan.chainId === TOKEN_LAUNCH_CHAIN_ID &&
    transaction.chainId === TOKEN_LAUNCH_CHAIN_ID &&
    transaction.from.toLowerCase() === plan.from.toLowerCase() &&
    transaction.to?.toLowerCase() === plan.to.toLowerCase() &&
    transaction.input.toLowerCase() === plan.data.toLowerCase() &&
    transaction.value === plan.value
  );
}

async function scanReplacementRange(
  client: PublicClient,
  wallet: string,
  nonce: bigint,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<{ transaction: ObservedTransaction | null; complete: boolean }> {
  const normalizedWallet = wallet.toLowerCase();
  for (let start = fromBlock; start <= toBlock; start += 16n) {
    const batch = await observedRpc("eth_getBlockByNumber", () =>
      Promise.all(
        Array.from({ length: Number(toBlock - start < 15n ? toBlock - start + 1n : 16n) }, (_, index) =>
          client.getBlock({ blockNumber: start + BigInt(index), includeTransactions: true }),
        ),
      ),
    );
    for (const [index, block] of batch.entries()) {
      if (!block.hash || block.number !== start + BigInt(index)) return { transaction: null, complete: false };
      for (const transaction of block.transactions as (ObservedTransaction | Hex)[]) {
        if (typeof transaction === "string") return { transaction: null, complete: false };
        if (transaction.from.toLowerCase() === normalizedWallet && BigInt(transaction.nonce) === nonce) {
          return { transaction, complete: true };
        }
      }
    }
  }
  return { transaction: null, complete: true };
}

function isNonceCancellation(transaction: ObservedTransaction, wallet: string): boolean {
  return transaction.to?.toLowerCase() === wallet.toLowerCase() &&
    transaction.value === 0n &&
    transaction.input === "0x";
}

async function markDifferentReplacement(
  row: TokenLaunchRow,
  replacement: ObservedTransaction,
): Promise<TokenLaunchReconciliationOutcome> {
  await recordTokenLaunchReceiptMismatchMetric("replacement").catch(() => undefined);
  const cancelled = isNonceCancellation(replacement, row.walletAddress);
  const updated = await db.transaction(async (tx) => {
    const replacementState = await transitionObservedLaunch(tx, row, {
      to: cancelled ? "cancelled" : "replaced",
      reasonCode: cancelled ? "TRANSACTION_CANCELLED" : "TRANSACTION_REPLACED",
      detail: { previousHash: row.transactionHash, replacementHash: replacement.hash },
      patch: {
        errorCode: cancelled ? "TRANSACTION_CANCELLED" : "TRANSACTION_REPLACED",
        errorSummary: cancelled
          ? "The wallet cancelled the launch with a zero-value self-transaction."
          : "The launch transaction nonce was consumed by a different transaction.",
        lastCheckedAt: new Date(),
      },
    });
    if (row.transactionPlanId) {
      await tx
        .update(schema.chainActionIntent)
        .set({
          status: cancelled ? "cancelled" : "failed",
          errorCode: cancelled ? "transaction_cancelled" : "transaction_replaced",
          errorMessage: cancelled ? "The approved transaction was cancelled" : "The approved transaction was replaced",
          updatedAt: new Date(),
        })
        .where(eq(schema.chainActionIntent.id, row.transactionPlanId));
    }
    return replacementState;
  });
  return { launchId: updated.id, status: updated.status, resolved: true };
}

async function attachEquivalentReplacement(row: TokenLaunchRow, transaction: ObservedTransaction): Promise<TokenLaunchRow> {
  return db.transaction(async (tx) => {
    const updated = await transitionObservedLaunch(tx, row, {
      to: "submitted",
      reasonCode: transaction.hash.toLowerCase() === row.transactionHash?.toLowerCase()
        ? "TRANSACTION_FOUND_AFTER_TIMEOUT"
        : "TRANSACTION_REPLACED_EQUIVALENT",
      detail: { previousHash: row.transactionHash, transactionHash: transaction.hash, nonce: transaction.nonce },
      patch: {
        transactionHash: transaction.hash.toLowerCase(),
        transactionNonce: BigInt(transaction.nonce),
        submittedAt: row.submittedAt ?? new Date(),
        errorCode: null,
        errorSummary: null,
      },
    });
    if (row.transactionPlanId) {
      await tx
        .update(schema.chainActionIntent)
        .set({
          txHash: transaction.hash.toLowerCase(),
          ...(row.status === "dropped" ? { status: "reconciliation_required", errorCode: null, errorMessage: null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.chainActionIntent.id, row.transactionPlanId));
    }
    return updated;
  });
}

async function clearReorgedConfirmation(row: TokenLaunchRow): Promise<TokenLaunchRow> {
  await recordTokenLaunchReorgMetric().catch(() => undefined);
  return db.transaction(async (tx) => {
    const reorged = await transitionObservedLaunch(tx, row, {
      to: "reorged",
      reasonCode: "CHAIN_REORG",
      patch: {
        receiptBlockNumber: null,
        receiptBlockHash: null,
        beneficiaryTokenId: null,
        confirmedAt: null,
        finalizedAt: null,
        lastCheckedBlockNumber: null,
        lastCheckedAt: new Date(),
        errorCode: "CHAIN_REORG",
        errorSummary: "The previously observed receipt block is no longer canonical.",
      },
    });
    if (row.transactionHash) {
      await tx.update(schema.chainTransaction)
        .set({ blockNumber: null, blockHash: null, receipt: null, softConfirmedAt: null, postedToL1At: null, finalizedAt: null })
        .where(and(eq(schema.chainTransaction.chainId, row.chainId), eq(schema.chainTransaction.hash, row.transactionHash)));
    }
    await tx.delete(schema.tokenLaunchPool).where(eq(schema.tokenLaunchPool.tokenLaunchId, row.id));
    await tx
      .delete(schema.chainTokenRegistryEntry)
      .where(
        and(
          eq(schema.chainTokenRegistryEntry.chainId, TOKEN_LAUNCH_CHAIN_ID),
          eq(schema.chainTokenRegistryEntry.sourceType, "archer_uniswap_instant_launch"),
          eq(schema.chainTokenRegistryEntry.sourceId, row.id),
        ),
      );
    if (row.transactionPlanId) {
      await tx
        .update(schema.chainActionIntent)
        .set({
          status: "reconciliation_required",
          errorCode: "chain_reorg",
          errorMessage: "The previously observed token launch receipt is no longer canonical",
          softConfirmedAt: null,
          postedToL1At: null,
          finalizedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.chainActionIntent.id, row.transactionPlanId));
    }
    return reorged;
  });
}

async function persistLaunchReceipt(
  tx: TokenLaunchTransaction,
  row: TokenLaunchRow,
  receipt: TransactionReceipt,
  calldataHash: string,
): Promise<void> {
  const evidence = {
    blockNumber: receipt.blockNumber,
    blockHash: receipt.blockHash,
    receipt: JSON.parse(JSON.stringify(receipt, (_, value: unknown) => typeof value === "bigint" ? value.toString() : value)) as unknown,
    softConfirmedAt: row.confirmedAt,
    ...(row.finalizedAt ? { postedToL1At: row.finalizedAt } : {}),
    finalizedAt: row.finalizedAt,
  };
  await tx.insert(schema.chainTransaction).values({
    chainId: row.chainId,
    hash: receipt.transactionHash.toLowerCase(),
    from: row.walletAddress,
    calldataHash,
    ...evidence,
  }).onConflictDoUpdate({
    target: [schema.chainTransaction.chainId, schema.chainTransaction.hash],
    set: {
      ...evidence,
      ...(row.finalizedAt ? {
        postedToL1At: sql`coalesce(${schema.chainTransaction.postedToL1At}, ${row.finalizedAt.toISOString()}::timestamptz)`,
      } : {}),
    },
  });
}

async function registerConfirmedLaunch(
  row: TokenLaunchRow,
  receipt: TransactionReceipt,
  calldataHash: string,
  events: ReconciledTokenLaunchEvents,
): Promise<TokenLaunchRow> {
  const snapshot = tokenLaunchStrategySnapshotSchema.parse(row.strategySnapshot);
  if (!row.predictedTokenAddress || !row.transactionHash || !row.poolId || !row.poolKey) {
    throw new LaunchVerificationError("Confirmed token launch is missing its immutable preparation fields");
  }
  if (
    events.strategyVariant !== row.strategyVariant ||
    events.feeBeneficiary?.toLowerCase() !== row.feeBeneficiary?.toLowerCase() ||
    snapshot.beneficiaryNftStandard !== (events.beneficiaryTokenId !== null)
  ) {
    throw new LaunchVerificationError("Confirmed creator-fee events do not match the immutable launch plan");
  }
  const tokenAddress = events.tokenAddress;
  const transactionHash = row.transactionHash;
  const poolId = events.poolId;
  const poolKey = events.poolKey;
  if (row.submittedAt) {
    await recordTokenLaunchReceiptDurationMetric(
      Math.max(0, (Date.now() - row.submittedAt.getTime()) / 1_000),
    ).catch(() => undefined);
  }
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`chain-token-registry:${TOKEN_LAUNCH_CHAIN_ID}:${tokenAddress.toLowerCase()}`}, 0))`,
    );
    const registryEntry = (
      await tx
        .select({
          sourceType: schema.chainTokenRegistryEntry.sourceType,
          sourceId: schema.chainTokenRegistryEntry.sourceId,
        })
        .from(schema.chainTokenRegistryEntry)
        .where(
          and(
            eq(schema.chainTokenRegistryEntry.chainId, TOKEN_LAUNCH_CHAIN_ID),
            sql`lower(${schema.chainTokenRegistryEntry.address}) = ${tokenAddress.toLowerCase()}`,
          ),
        )
        .limit(1)
    )[0];
    if (
      registryEntry &&
      (registryEntry.sourceType !== "archer_uniswap_instant_launch" || registryEntry.sourceId !== row.id)
    ) {
      throw new LaunchVerificationError("The launched address conflicts with an existing canonical token registry entry");
    }
    const confirmed = await transitionObservedLaunch(tx, row, {
      to: "confirmed",
      reasonCode: "receipt_events_verified",
      detail: {
        transactionHash: row.transactionHash,
        blockNumber: receipt.blockNumber.toString(),
        poolId,
        creatorFeesEnabled: row.creatorFeesEnabled,
        feeBeneficiary: events.feeBeneficiary,
        beneficiaryTokenId: events.beneficiaryTokenId,
      },
      patch: {
        poolId,
        poolKey,
        beneficiaryTokenId: events.beneficiaryTokenId,
        receiptBlockNumber: receipt.blockNumber,
        receiptBlockHash: receipt.blockHash,
        confirmedAt: new Date(),
        lastCheckedBlockNumber: receipt.blockNumber,
        lastCheckedAt: new Date(),
        errorCode: null,
        errorSummary: null,
      },
    });
    await persistLaunchReceipt(tx, confirmed, receipt, calldataHash);
    await tx
      .insert(schema.chainTokenRegistryEntry)
      .values({
        chainId: TOKEN_LAUNCH_CHAIN_ID,
        address: tokenAddress,
        standard: "erc20",
        symbol: row.tokenSymbol,
        name: row.tokenName,
        decimals: row.tokenDecimals,
        sourceType: "archer_uniswap_instant_launch",
        sourceId: row.id,
        sourceVersion: TOKEN_LAUNCH_DEPLOYMENT.registryId,
        sourceGeneratedAt: new Date(),
        assetStatus: "active",
        metadata: {
          assetType: "erc20_community_token",
          verification: "factory_attested",
          issuerVerification: "unverified",
          officialRobinhoodAsset: false,
          origin: "archer_uniswap_instant_launch",
          creatorWallet: row.walletAddress,
          description: row.description,
          website: row.website,
          image: row.imageUri,
          extraData: row.metadataExtraData,
          tokenLaunchId: row.id,
          poolId,
          creatorFeesEnabled: row.creatorFeesEnabled,
          feeBeneficiary: events.feeBeneficiary,
          beneficiaryTokenId: events.beneficiaryTokenId,
        },
        lastRefreshedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [schema.chainTokenRegistryEntry.chainId, schema.chainTokenRegistryEntry.address],
        set: {
          symbol: row.tokenSymbol,
          name: row.tokenName,
          decimals: row.tokenDecimals,
          sourceType: "archer_uniswap_instant_launch",
          sourceId: row.id,
          sourceVersion: TOKEN_LAUNCH_DEPLOYMENT.registryId,
          assetStatus: "active",
          metadata: {
            assetType: "erc20_community_token",
            verification: "factory_attested",
            issuerVerification: "unverified",
            officialRobinhoodAsset: false,
            origin: "archer_uniswap_instant_launch",
            creatorWallet: row.walletAddress,
            description: row.description,
            website: row.website,
            image: row.imageUri,
            extraData: row.metadataExtraData,
            tokenLaunchId: row.id,
            poolId,
            creatorFeesEnabled: row.creatorFeesEnabled,
            feeBeneficiary: events.feeBeneficiary,
            beneficiaryTokenId: events.beneficiaryTokenId,
          },
          lastRefreshedAt: new Date(),
        },
      });
    await tx
      .insert(schema.tokenLaunchPool)
      .values({
        tokenLaunchId: row.id,
        chainId: TOKEN_LAUNCH_CHAIN_ID,
        poolId,
        tokenAddress,
        currency0: getAddress(poolKey.currency0),
        currency1: getAddress(poolKey.currency1),
        fee: poolKey.fee,
        tickSpacing: poolKey.tickSpacing,
        hooks: getAddress(poolKey.hooks),
        strategy: events.strategy,
        feeSplitter: events.feeSplitter,
        transactionHash,
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash,
        registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
      })
      .onConflictDoUpdate({
        target: schema.tokenLaunchPool.tokenLaunchId,
        set: {
          poolId,
          tokenAddress,
          currency0: poolKey.currency0,
          currency1: poolKey.currency1,
          fee: poolKey.fee,
          tickSpacing: poolKey.tickSpacing,
          hooks: poolKey.hooks,
          strategy: events.strategy,
          feeSplitter: events.feeSplitter,
          transactionHash,
          blockNumber: receipt.blockNumber,
          blockHash: receipt.blockHash,
          registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
        },
      });
    await tx
      .insert(schema.workspaceCustomToken)
      .values({
        workspaceId: row.workspaceId,
        chainId: TOKEN_LAUNCH_CHAIN_ID,
        tokenAddress,
        sourceLaunchId: row.id,
        addedByUserId: row.userId,
        isRecent: true,
        isWatchlisted: false,
      })
      .onConflictDoUpdate({
        target: [schema.workspaceCustomToken.workspaceId, schema.workspaceCustomToken.chainId, schema.workspaceCustomToken.tokenAddress],
        set: { sourceLaunchId: row.id, isRecent: true, updatedAt: new Date() },
      });
    await tx.insert(schema.auditEvent).values({
      userId: row.userId,
      actorType: "system",
      eventType: "token_launch.confirmed",
      entityType: "token_launch",
      entityId: row.id,
      metadataRedacted: {
        workspaceId: row.workspaceId,
        chainId: TOKEN_LAUNCH_CHAIN_ID,
        tokenAddress,
        poolId,
        poolKey,
        transactionHash: row.transactionHash,
        registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
        creatorFeesEnabled: row.creatorFeesEnabled,
        feeBeneficiary: events.feeBeneficiary,
        beneficiaryTokenId: events.beneficiaryTokenId,
        strategy: events.strategy,
        feeSplitter: events.feeSplitter,
      },
    });
    if (row.transactionPlanId) {
      await tx
        .update(schema.chainActionIntent)
        .set({
          status: "soft_confirmed",
          txHash: transactionHash,
          softConfirmedAt: confirmed.confirmedAt,
          errorCode: null,
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.chainActionIntent.id, row.transactionPlanId),
            inArray(schema.chainActionIntent.status, ["signing", "submitted", "unknown", "reconciliation_required", "reverted"]),
          ),
        );
    }
    return confirmed;
  });
}

export async function reconcileTokenLaunchByPlan(transactionPlanId: string): Promise<TokenLaunchReconciliationOutcome | null> {
  const loaded = await loadByPlan(transactionPlanId);
  if (!loaded) return null;
  let row = loaded.launch;
  if (["finalized", "reverted", "receipt_mismatch", "replaced", "cancelled", "rejected_by_user"].includes(row.status)) {
    return { launchId: row.id, status: row.status, resolved: true };
  }
  if (!row.predictedTokenAddress || !row.poolId || !row.transactionHash) {
    return { launchId: row.id, status: row.status, resolved: false };
  }
  const expectedTokenAddress = getAddress(row.predictedTokenAddress);
  const expectedPoolId = row.poolId as Hex;
  const client = getRobinhoodChainClients().public;
  const [finalizedBlock, safeBlock] = await Promise.all([
    observedRpc("eth_getBlockByNumber", () => client.getBlock({ blockTag: "finalized" })).catch(() => null),
    loaded.intent.status === "posted_to_l1" ? null :
      observedRpc("eth_getBlockByNumber", () => client.getBlock({ blockTag: "safe" })).catch(() => null),
  ]);
  if (row.status === "confirmed") {
    if (row.receiptBlockNumber === null || !row.receiptBlockHash) {
      return markReceiptMismatch(row, "The confirmed launch is missing its canonical receipt anchor.", "events");
    }
    const anchor = row.receiptBlockNumber;
    const storedCanonicalBlock = await observedRpc("eth_getBlockByNumber", () =>
      client.getBlock({ blockNumber: anchor }),
    );
    if (!storedCanonicalBlock.hash) return { launchId: row.id, status: row.status, resolved: false };
    if (storedCanonicalBlock.hash.toLowerCase() !== row.receiptBlockHash.toLowerCase()) {
      row = await clearReorgedConfirmation(row);
    }
  }
  const plan = planFromStorage((loaded.intent.normalizedPayload as { plan?: unknown }).plan);
  let txHash = loaded.launch.transactionHash as Hex;
  let transaction = await observedRpc("eth_getTransactionByHash", () =>
    client.getTransaction({ hash: txHash }),
  ).catch((error: unknown) => {
    if (error instanceof TransactionNotFoundError) return null;
    throw error;
  }) as ObservedTransaction | null;
  const readReceipt = () => observedRpc("eth_getTransactionReceipt", () =>
    client.getTransactionReceipt({ hash: txHash }),
  ).catch((error: unknown) => {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  });
  if (!transaction && row.status !== "confirmed" && row.transactionNonce !== null) {
    const confirmedNonce = await observedRpc("eth_getTransactionCount", () =>
      client.getTransactionCount({ address: getAddress(row.walletAddress), blockTag: "latest" }),
    );
    if (BigInt(confirmedNonce) > row.transactionNonce) {
      // Only checkpoint finalized blocks: a reorg must not hide a replacement
      // behind a cursor, and a temporary nonce consumer cannot end the launch.
      const firstUnchecked = row.lastCheckedBlockNumber === null
        ? row.simulationBlockNumber ?? 0n
        : row.lastCheckedBlockNumber + 1n;
      if (finalizedBlock?.hash && firstUnchecked <= finalizedBlock.number) {
        const rangeEnd = firstUnchecked + 511n < finalizedBlock.number ? firstUnchecked + 511n : finalizedBlock.number;
        const scan = await scanReplacementRange(client, row.walletAddress, row.transactionNonce, firstUnchecked, rangeEnd);
        if (!scan.complete) return { launchId: row.id, status: row.status, resolved: false };
        if (scan.transaction) {
          transaction = scan.transaction;
          txHash = transaction.hash;
        } else {
          await recordCheck(row, rangeEnd);
        }
      }
      if (!transaction) return { launchId: row.id, status: row.status, resolved: false };
    }
  }
  if (!transaction) {
    if (row.submittedAt && Date.now() - row.submittedAt.getTime() > 60 * 60 * 1_000 &&
        (row.status === "submitted" || row.status === "reorged") && !(await readReceipt())) {
      row = await db.transaction(async (tx) => {
        const dropped = await transitionObservedLaunch(tx, row, {
          to: "dropped",
          reasonCode: "TRANSACTION_DROPPED",
          patch: {
            errorCode: "TRANSACTION_DROPPED",
            errorSummary: "The wallet-reported transaction was not found after the pending timeout.",
            lastCheckedAt: new Date(),
          },
        });
        await tx.update(schema.chainActionIntent).set({
          status: "failed",
          errorCode: "transaction_dropped",
          errorMessage: "The wallet-reported transaction was not found after the pending timeout",
          updatedAt: new Date(),
        }).where(eq(schema.chainActionIntent.id, transactionPlanId));
        return dropped;
      });
    } else {
      await recordCheck(row);
    }
    return { launchId: row.id, status: row.status, resolved: row.status === "dropped" };
  }
  if (transaction.hash.toLowerCase() !== txHash.toLowerCase()) {
    throw new Error("RPC returned a transaction for a different hash");
  }
  const receipt = await readReceipt();
  if (!receipt) {
    await recordCheck(row);
    return { launchId: row.id, status: row.status, resolved: false };
  }
  if (receipt.transactionHash.toLowerCase() !== txHash.toLowerCase()) {
    throw new Error("RPC returned a receipt for a different transaction");
  }
  const canonicalBlock = await observedRpc("eth_getBlockByNumber", () =>
    client.getBlock({ blockNumber: receipt.blockNumber }),
  );
  if (!canonicalBlock.hash || canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) {
    // A stale receipt is not evidence that the stored anchor was orphaned.
    return { launchId: row.id, status: row.status, resolved: false };
  }
  if (row.status === "confirmed" &&
      (row.receiptBlockNumber !== receipt.blockNumber || row.receiptBlockHash?.toLowerCase() !== receipt.blockHash.toLowerCase())) {
    row = await clearReorgedConfirmation(row);
  }
  const hashChanged = txHash.toLowerCase() !== row.transactionHash?.toLowerCase();
  const receiptFinalized = Boolean(finalizedBlock?.hash && finalizedBlock.number >= receipt.blockNumber &&
    (finalizedBlock.number !== receipt.blockNumber || finalizedBlock.hash.toLowerCase() === receipt.blockHash.toLowerCase()));
  if (!matchesLaunchPlan(transaction, plan)) {
    if (hashChanged) {
      return receiptFinalized
        ? markDifferentReplacement(row, transaction)
        : { launchId: row.id, status: row.status, resolved: false };
    }
    return markReceiptMismatch(row, "The mined transaction does not match the immutable launch plan.");
  }
  if (row.status === "dropped" || hashChanged) row = await attachEquivalentReplacement(row, transaction);
  if (receipt.status === "reverted") {
    if (!receiptFinalized) return { launchId: row.id, status: row.status, resolved: false };
    if (row.status === "confirmed") row = await clearReorgedConfirmation(row);
    const reverted = await db.transaction(async (tx) => {
      const revertedState = await transitionObservedLaunch(tx, row, {
        to: "reverted",
        reasonCode: "TRANSACTION_REVERTED",
        patch: {
          receiptBlockNumber: receipt.blockNumber,
          receiptBlockHash: receipt.blockHash,
          errorCode: "TRANSACTION_REVERTED",
          errorSummary: "The launch transaction reverted on chain.",
          lastCheckedBlockNumber: receipt.blockNumber,
          lastCheckedAt: new Date(),
        },
      });
      await persistLaunchReceipt(tx, revertedState, receipt, loaded.intent.normalizedHash);
      if (row.transactionPlanId) {
        await tx
          .update(schema.chainActionIntent)
          .set({
            status: "reverted",
            errorCode: "transaction_reverted",
            errorMessage: "The launch transaction reverted on chain",
            updatedAt: new Date(),
          })
          .where(eq(schema.chainActionIntent.id, row.transactionPlanId));
      }
      return revertedState;
    });
    return { launchId: reverted.id, status: reverted.status, resolved: true };
  }
  if (receipt.status !== "success") return { launchId: row.id, status: row.status, resolved: false };
  let launchEvents: ReconciledTokenLaunchEvents;
  try {
    const strategySnapshot = tokenLaunchStrategySnapshotSchema.parse(row.strategySnapshot);
    const strategyVariant = row.strategyVariant;
    if (
      !["canonical_fees_off", "canonical_fees_on", "user_deployed"].includes(strategyVariant) ||
      row.creatorFeesEnabled !== strategySnapshot.beneficiaryVaultEnabled ||
      (strategySnapshot.beneficiaryVaultEnabled && !row.feeBeneficiary) ||
      (!strategySnapshot.beneficiaryVaultEnabled && row.feeBeneficiary !== null)
    ) {
      throw new Error("Persisted creator-fee configuration is inconsistent");
    }
    launchEvents = reconcileTokenLaunchEvents(receipt.logs, {
      tokenAddress: expectedTokenAddress,
      poolId: expectedPoolId,
      feeBeneficiary: strategySnapshot.beneficiaryVaultEnabled ? getAddress(row.feeBeneficiary!) : null,
      strategyVariant: strategyVariant as ReconciledTokenLaunchEvents["strategyVariant"],
      strategySnapshot,
    });
  } catch (error) {
    if (!receiptFinalized) return { launchId: row.id, status: row.status, resolved: false };
    return markReceiptMismatch(
      row,
      error instanceof Error ? error.message : "Required launch events were not found",
      "events",
    );
  }
  if (row.status === "submitted" || row.status === "reorged") {
    try {
      row = await registerConfirmedLaunch(row, receipt, loaded.intent.normalizedHash, launchEvents);
    } catch (error) {
      if (!(error instanceof LaunchVerificationError)) throw error;
      return markReceiptMismatch(row, error.message, "registry");
    }
  }
  if (receiptFinalized && row.status === "confirmed") {
    const finalized = await db.transaction(async (tx) => {
      const finalizedAt = new Date();
      const finalizedState = await transitionObservedLaunch(tx, row, {
        to: "finalized",
        reasonCode: "finalized_head_reached",
        patch: { finalizedAt, lastCheckedBlockNumber: receipt.blockNumber, lastCheckedAt: finalizedAt },
      });
      await persistLaunchReceipt(tx, finalizedState, receipt, loaded.intent.normalizedHash);
      if (row.transactionPlanId) {
        await tx
          .update(schema.chainActionIntent)
          .set({
            status: "finalized",
            postedToL1At: sql`coalesce(${schema.chainActionIntent.postedToL1At}, ${finalizedAt.toISOString()}::timestamptz)`,
            finalizedAt,
            errorCode: null,
            errorMessage: null,
            updatedAt: finalizedAt,
          })
          .where(
            and(
              eq(schema.chainActionIntent.id, row.transactionPlanId),
              inArray(schema.chainActionIntent.status, [
                "signing",
                "submitted",
                "soft_confirmed",
                "posted_to_l1",
                "unknown",
                "reconciliation_required",
              ]),
            ),
          );
      }
      return finalizedState;
    });
    return { launchId: finalized.id, status: finalized.status, resolved: true };
  }
  if (row.status === "confirmed" && safeBlock?.hash && safeBlock.number >= receipt.blockNumber &&
      (safeBlock.number !== receipt.blockNumber || safeBlock.hash.toLowerCase() === receipt.blockHash.toLowerCase())) {
    await db.transaction(async (tx) => {
      await transitionObservedLaunch(tx, row, { to: "confirmed" });
      const now = new Date();
      const [posted] = await tx.update(schema.chainActionIntent)
        .set({ status: "posted_to_l1", postedToL1At: now, updatedAt: now })
        .where(and(eq(schema.chainActionIntent.id, transactionPlanId), eq(schema.chainActionIntent.status, "soft_confirmed")))
        .returning({ id: schema.chainActionIntent.id });
      if (posted) {
        await tx.update(schema.chainTransaction)
          .set({ postedToL1At: now })
          .where(and(eq(schema.chainTransaction.chainId, row.chainId), eq(schema.chainTransaction.hash, txHash.toLowerCase())));
      }
    });
  }
  await recordCheck(row);
  return { launchId: row.id, status: row.status, resolved: false };
}

export async function reconcileTokenLaunch(launchId: string): Promise<TokenLaunchReconciliationOutcome> {
  const row = (
    await db.select().from(schema.tokenLaunch).where(eq(schema.tokenLaunch.id, launchId)).limit(1)
  )[0];
  if (!row?.transactionPlanId) throw new Error("Token launch has no transaction plan");
  const result = await reconcileTokenLaunchByPlan(row.transactionPlanId);
  if (!result) throw new Error("Token launch reconciliation target does not exist");
  return result;
}
