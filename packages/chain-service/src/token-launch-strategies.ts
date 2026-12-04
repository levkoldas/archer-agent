import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import type { ExecutionPlan } from "@robinhood-agent/chain";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_CREATE2_DEPLOYER,
  TOKEN_LAUNCH_NATIVE_CURRENCY,
  TOKEN_LAUNCH_PROTOCOL,
  attestCompatibleFeeSplitter,
  attestCompatibleInstantLaunchStrategy,
  beneficiaryVaultReadAbi,
  buildTokenLaunchStrategyDeployment,
  getRobinhoodChainClients,
  robinhoodChainNetwork,
  tokenLaunchComponent,
  tokenLaunchStrategyProfileInputSchema,
  tokenLaunchStrategyProfileViewSchema,
  type TokenLaunchCreate2Deployment,
  type TokenLaunchFeeSplit,
  type TokenLaunchStrategyDeploymentPlan,
  type TokenLaunchStrategyProfileInput,
  type TokenLaunchStrategyProfileView,
} from "@robinhood-agent/robinhood-chain";
import { Conflict, NotFound } from "@robinhood-agent/shared";
import { getAddress, isAddressEqual } from "viem";
import { resolveExternalWalletExecutionAccount } from "./capability.js";
import { createChainActionIntentInTransaction, prepareChainAction } from "./intents.js";
import { currentChainPolicy } from "./policy.js";

type ProfileRow = typeof schema.tokenLaunchStrategyProfile.$inferSelect;
type IntentRow = typeof schema.chainActionIntent.$inferSelect;
type Stage = "fee_splitter" | "strategy";

const TERMINAL_FAILURES = new Set([
  "simulation_failed",
  "eligibility_denied",
  "policy_denied",
  "reverted",
  "failed",
  "expired",
  "cancelled",
]);
const SUBMITTED = new Set(["submitted", "soft_confirmed", "posted_to_l1", "finalized", "unknown", "reconciliation_required"]);

function inputFromRow(row: ProfileRow): TokenLaunchStrategyProfileInput {
  return tokenLaunchStrategyProfileInputSchema.parse({
    clientRequestId: row.clientRequestId,
    label: row.label,
    feeSplits: row.feeSplits,
    beneficiaryVault: row.beneficiaryVaultAddress,
    initialTick: row.initialTick,
    feeSplitterSalt: row.feeSplitterSalt,
    strategySalt: row.strategySalt,
  });
}

function planFromRow(row: ProfileRow): TokenLaunchStrategyDeploymentPlan {
  const plan = buildTokenLaunchStrategyDeployment(inputFromRow(row));
  if (
    plan.feeSplitter.initCodeHash.toLowerCase() !== row.feeSplitterInitCodeHash.toLowerCase() ||
    plan.strategy.initCodeHash.toLowerCase() !== row.strategyInitCodeHash.toLowerCase() ||
    !isAddressEqual(plan.feeSplitter.predictedAddress, getAddress(row.predictedFeeSplitterAddress)) ||
    !isAddressEqual(plan.strategy.predictedAddress, getAddress(row.predictedStrategyAddress))
  ) {
    throw new Conflict("The persisted strategy profile no longer reproduces its deployment addresses");
  }
  return plan;
}

function equalSplits(left: readonly TokenLaunchFeeSplit[], right: readonly TokenLaunchFeeSplit[]): boolean {
  return left.length === right.length && left.every((split, index) => {
    const other = right[index];
    return other !== undefined &&
      isAddressEqual(split.recipient, other.recipient) &&
      split.nativeBps === other.nativeBps &&
      split.tokenBps === other.tokenBps &&
      split.useCallback === other.useCallback;
  });
}

async function loadProfile(userId: string, profileId: string): Promise<ProfileRow> {
  const row = (await db.select().from(schema.tokenLaunchStrategyProfile).where(and(
    eq(schema.tokenLaunchStrategyProfile.id, profileId),
    eq(schema.tokenLaunchStrategyProfile.userId, userId),
  )).limit(1))[0];
  if (!row) throw new NotFound("Token-launch strategy profile was not found");
  return row;
}

async function loadIntents(row: ProfileRow): Promise<{ feeSplitter?: IntentRow; strategy?: IntentRow }> {
  const ids = [row.feeSplitterIntentId, row.strategyIntentId].filter((value): value is string => Boolean(value));
  if (ids.length === 0) return {};
  const rows = await db.select().from(schema.chainActionIntent).where(inArray(schema.chainActionIntent.id, ids));
  const feeSplitter = rows.find((intent) => intent.id === row.feeSplitterIntentId);
  const strategy = rows.find((intent) => intent.id === row.strategyIntentId);
  return {
    ...(feeSplitter ? { feeSplitter } : {}),
    ...(strategy ? { strategy } : {}),
  };
}

async function assertFeeSplitterMatches(row: ProfileRow): Promise<void> {
  const snapshot = await attestCompatibleFeeSplitter(
    getRobinhoodChainClients().public,
    getAddress(row.predictedFeeSplitterAddress),
  );
  if (!isAddressEqual(snapshot.positionManager, tokenLaunchComponent("positionManager").address)) {
    throw new Conflict("The deployed FeeSplitter uses a different PositionManager");
  }
  if (!equalSplits(snapshot.feeSplits, inputFromRow(row).feeSplits)) {
    throw new Conflict("The deployed FeeSplitter does not match this profile's fee splits");
  }
}

async function assertStrategyMatches(row: ProfileRow): Promise<void> {
  const snapshot = await attestCompatibleInstantLaunchStrategy(
    getRobinhoodChainClients().public,
    getAddress(row.predictedStrategyAddress),
  );
  if (
    !isAddressEqual(snapshot.feeSplitter, getAddress(row.predictedFeeSplitterAddress)) ||
    !isAddressEqual(snapshot.beneficiaryVault, getAddress(row.beneficiaryVaultAddress)) ||
    snapshot.initialTick !== row.initialTick ||
    !equalSplits(snapshot.feeSplits, inputFromRow(row).feeSplits)
  ) {
    throw new Conflict("The deployed strategy does not match this profile");
  }
}

function intentFailure(intent: IntentRow | undefined): string | null {
  if (!intent || !TERMINAL_FAILURES.has(intent.status)) return null;
  return intent.errorMessage ?? `Deployment action ended in ${intent.status}`;
}

async function profileView(row: ProfileRow): Promise<TokenLaunchStrategyProfileView> {
  const client = getRobinhoodChainClients().public;
  const [intents, splitterCode, strategyCode] = await Promise.all([
    loadIntents(row),
    client.getCode({ address: getAddress(row.predictedFeeSplitterAddress) }),
    client.getCode({ address: getAddress(row.predictedStrategyAddress) }),
  ]);
  let status: TokenLaunchStrategyProfileView["status"];
  let currentIntentId: string | null = null;
  let error: string | null = null;
  try {
    if (strategyCode && strategyCode !== "0x") {
      await assertStrategyMatches(row);
      status = "ready";
    } else if (intents.strategy) {
      error = intentFailure(intents.strategy);
      if (error) status = "failed";
      else if (SUBMITTED.has(intents.strategy.status)) status = "strategy_pending";
      else {
        status = "strategy_ready_to_confirm";
        currentIntentId = intents.strategy.id;
      }
    } else if (splitterCode && splitterCode !== "0x") {
      await assertFeeSplitterMatches(row);
      status = "ready_for_strategy";
    } else {
      error = intentFailure(intents.feeSplitter);
      if (error) status = "failed";
      else if (intents.feeSplitter && SUBMITTED.has(intents.feeSplitter.status)) status = "fee_splitter_pending";
      else {
        status = "fee_splitter_ready_to_confirm";
        currentIntentId = intents.feeSplitter?.id ?? null;
      }
    }
  } catch (cause) {
    status = "failed";
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return tokenLaunchStrategyProfileViewSchema.parse({
    id: row.id,
    label: row.label,
    chainId: TOKEN_LAUNCH_CHAIN_ID,
    wallet: getAddress(row.walletAddress),
    status,
    currentIntentId,
    feeSplitterIntentId: row.feeSplitterIntentId,
    strategyIntentId: row.strategyIntentId,
    feeSplitter: getAddress(row.predictedFeeSplitterAddress),
    strategy: getAddress(row.predictedStrategyAddress),
    beneficiaryVault: getAddress(row.beneficiaryVaultAddress),
    initialTick: row.initialTick,
    feeSplitterSalt: row.feeSplitterSalt,
    strategySalt: row.strategySalt,
    feeSplits: row.feeSplits,
    sourceCommit: row.sourceCommit,
    error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

async function assertProfileAccess(userId: string) {
  const policy = await currentChainPolicy(userId);
  if (!policy.mainnetEnabled) {
    throw new Conflict("Robinhood Chain mainnet actions are disabled by your chain policy");
  }
  const executionAccount = await resolveExternalWalletExecutionAccount(userId, TOKEN_LAUNCH_CHAIN_ID);
  if (!executionAccount) throw new Conflict("No external Robinhood Chain wallet is linked");
  return executionAccount;
}

async function validateExternalConstructorInputs(input: TokenLaunchStrategyProfileInput): Promise<void> {
  const client = getRobinhoodChainClients().public;
  await Promise.all(input.feeSplits.filter((split) => split.useCallback).map(async (split) => {
    const code = await client.getCode({ address: split.recipient });
    if (!code || code === "0x") {
      throw new Conflict(`Callback recipient ${split.recipient} must already be a contract`);
    }
  }));
  if (!isAddressEqual(input.beneficiaryVault, TOKEN_LAUNCH_NATIVE_CURRENCY)) {
    const code = await client.getCode({ address: input.beneficiaryVault });
    if (!code || code === "0x") throw new Conflict("The beneficiary vault must be zero or a deployed contract");
    const positionManager = await client.readContract({
      address: input.beneficiaryVault,
      abi: beneficiaryVaultReadAbi,
      functionName: "positionManager",
    }).catch(() => null);
    if (!positionManager || !isAddressEqual(positionManager, tokenLaunchComponent("positionManager").address)) {
      throw new Conflict("The beneficiary vault must use the canonical PositionManager");
    }
  }
}

async function createDeploymentIntent(
  userId: string,
  row: ProfileRow,
  deployment: TokenLaunchCreate2Deployment,
  executionAccountId: string,
  stage: Stage,
): Promise<IntentRow> {
  const plan: ExecutionPlan = {
    type: "transaction",
    chainId: TOKEN_LAUNCH_CHAIN_ID,
    from: getAddress(row.walletAddress),
    to: TOKEN_LAUNCH_CREATE2_DEPLOYER,
    value: 0n,
    data: deployment.transactionData,
  };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`token-launch-profile:${row.id}:${stage}`}, 0))`);
    const fresh = (await tx.select().from(schema.tokenLaunchStrategyProfile).where(eq(schema.tokenLaunchStrategyProfile.id, row.id)).limit(1))[0];
    if (!fresh) throw new NotFound("Token-launch strategy profile was not found");
    const existingId = stage === "fee_splitter" ? fresh.feeSplitterIntentId : fresh.strategyIntentId;
    if (existingId) {
      const existing = (await tx.select().from(schema.chainActionIntent).where(eq(schema.chainActionIntent.id, existingId)).limit(1))[0];
      if (!existing) throw new Conflict("The profile references a missing deployment action");
      return existing;
    }
    const intent = await createChainActionIntentInTransaction(tx, userId, {
      chainId: TOKEN_LAUNCH_CHAIN_ID,
      executionAccountId,
      actionClass: "token_launch",
      kind: stage === "fee_splitter" ? "token_launch_fee_splitter_deployment" : "token_launch_strategy_deployment",
      protocol: TOKEN_LAUNCH_PROTOCOL,
      target: TOKEN_LAUNCH_CREATE2_DEPLOYER,
      plan,
      source: "direct_ui",
      clientIdempotencyKey: `token-launch-profile:${row.clientRequestId}:${stage}`,
      originSurface: "launchpad",
      originMetadata: {
        profileId: row.id,
        deploymentStage: stage,
        contract: deployment.contract,
        predictedAddress: deployment.predictedAddress,
        initCodeHash: deployment.initCodeHash,
        sourceCommit: row.sourceCommit,
      },
    });
    await tx.update(schema.tokenLaunchStrategyProfile).set({
      ...(stage === "fee_splitter" ? { feeSplitterIntentId: intent.id } : { strategyIntentId: intent.id }),
      updatedAt: new Date(),
    }).where(eq(schema.tokenLaunchStrategyProfile.id, row.id));
    return intent;
  });
}

export async function createTokenLaunchStrategyProfile(
  userId: string,
  rawInput: TokenLaunchStrategyProfileInput,
): Promise<TokenLaunchStrategyProfileView> {
  const input = tokenLaunchStrategyProfileInputSchema.parse(rawInput);
  const executionAccount = await assertProfileAccess(userId);
  await validateExternalConstructorInputs(input);
  const wallet = getAddress(executionAccount.address);
  const deployment = buildTokenLaunchStrategyDeployment(input);
  let row = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`token-launch-profile-create:${userId}`}, 0))`);
    const existing = (await tx.select().from(schema.tokenLaunchStrategyProfile).where(and(
      eq(schema.tokenLaunchStrategyProfile.workspaceId, userId),
      eq(schema.tokenLaunchStrategyProfile.clientRequestId, input.clientRequestId),
    )).limit(1))[0];
    if (existing) return existing;
    const [created] = await tx.insert(schema.tokenLaunchStrategyProfile).values({
      workspaceId: userId,
      userId,
      clientRequestId: input.clientRequestId,
      chainId: TOKEN_LAUNCH_CHAIN_ID,
      walletAddress: wallet,
      label: input.label,
      feeSplits: input.feeSplits,
      beneficiaryVaultAddress: input.beneficiaryVault,
      initialTick: input.initialTick,
      sourceCommit: deployment.sourceCommit,
      feeSplitterSalt: deployment.feeSplitter.salt,
      strategySalt: deployment.strategy.salt,
      feeSplitterInitCodeHash: deployment.feeSplitter.initCodeHash,
      strategyInitCodeHash: deployment.strategy.initCodeHash,
      predictedFeeSplitterAddress: deployment.feeSplitter.predictedAddress,
      predictedStrategyAddress: deployment.strategy.predictedAddress,
    }).returning();
    if (!created) throw new Conflict("Unable to persist the strategy profile");
    return created;
  });
  const storedDeployment = planFromRow(row);
  const existingCode = await getRobinhoodChainClients().public.getCode({ address: storedDeployment.feeSplitter.predictedAddress });
  if (!existingCode || existingCode === "0x") {
    const intent = await createDeploymentIntent(userId, row, storedDeployment.feeSplitter, executionAccount.id, "fee_splitter");
    await prepareChainAction(userId, intent.id, {
      network: robinhoodChainNetwork(),
      executionAccountAddress: wallet,
    });
    row = await loadProfile(userId, row.id);
  } else {
    await assertFeeSplitterMatches(row);
  }
  return profileView(row);
}

export async function prepareTokenLaunchStrategyDeployment(
  userId: string,
  profileId: string,
): Promise<TokenLaunchStrategyProfileView> {
  const executionAccount = await assertProfileAccess(userId);
  let row = await loadProfile(userId, profileId);
  if (!isAddressEqual(getAddress(executionAccount.address), getAddress(row.walletAddress))) {
    throw new Conflict("The linked wallet differs from the wallet that created this profile");
  }
  await assertFeeSplitterMatches(row);
  const deployment = planFromRow(row);
  const existingCode = await getRobinhoodChainClients().public.getCode({ address: deployment.strategy.predictedAddress });
  if (existingCode && existingCode !== "0x") {
    await assertStrategyMatches(row);
    return profileView(row);
  }
  const intent = await createDeploymentIntent(userId, row, deployment.strategy, executionAccount.id, "strategy");
  await prepareChainAction(userId, intent.id, {
    network: robinhoodChainNetwork(),
    executionAccountAddress: getAddress(row.walletAddress),
  });
  row = await loadProfile(userId, profileId);
  return profileView(row);
}

export async function getTokenLaunchStrategyProfile(
  userId: string,
  profileId: string,
): Promise<TokenLaunchStrategyProfileView> {
  return profileView(await loadProfile(userId, profileId));
}

export async function listTokenLaunchStrategyProfiles(userId: string): Promise<TokenLaunchStrategyProfileView[]> {
  const rows = await db.select().from(schema.tokenLaunchStrategyProfile).where(
    eq(schema.tokenLaunchStrategyProfile.workspaceId, userId),
  ).orderBy(desc(schema.tokenLaunchStrategyProfile.createdAt));
  return Promise.all(rows.map(profileView));
}
