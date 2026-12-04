import { randomBytes } from "node:crypto";
import { and, desc, eq, ilike, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { getEnv } from "@robinhood-agent/config";
import {
  GAS_LIMIT_MARGIN_BPS,
  domainHashedHex,
  planFromStorage,
  type ChainNetwork,
  type ExecutionPlan,
} from "@robinhood-agent/chain";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_DEPLOYMENT,
  TOKEN_LAUNCH_NATIVE_CURRENCY,
  TOKEN_LAUNCH_PROTOCOL,
  ARCHER_LIQUIDITY_LAUNCHER_ABI,
  attestCompatibleInstantLaunchStrategy,
  attestTokenLaunchDeployment,
  buildTokenLaunch,
  getRobinhoodChainClients,
  robinhoodChainNetwork,
  readTokenLaunchCreatorFeeState,
  tokenLaunchCanonicalRequestSchema,
  tokenLaunchFormSchema,
  tokenLaunchMetadataSchema,
  tokenLaunchPoolKeySchema,
  tokenLaunchComponent,
  tokenLaunchStrategySnapshotSchema,
  tokenLaunchSdk,
  verifyTokenLaunchCalldata,
  type TokenLaunchForm,
  type TokenLaunchStrategySnapshot,
} from "@robinhood-agent/robinhood-chain";
import { Conflict, NotFound } from "@robinhood-agent/shared";
import { bytesToHex, formatUnits, getAddress, isAddressEqual, keccak256, type Address, type Hex } from "viem";
import { z, ZodError } from "zod";
import { resolveExternalWalletExecutionAccount } from "./capability.js";
import { createChainActionIntentInTransaction, prepareChainAction, rejectChainAction } from "./intents.js";
import { currentChainPolicy } from "./policy.js";
import { simulateExecutionPlan } from "./simulation.js";
import { TokenLaunchError, tokenLaunchError, type TokenLaunchErrorCode } from "./token-launch-errors.js";
import {
  transitionTokenLaunch,
  transitionTokenLaunchInTransaction,
  type TokenLaunchRow,
  type TokenLaunchStatus,
  type TokenLaunchTransaction,
} from "./token-launch-state.js";
import {
  recordTokenLaunchAttestationMetric,
  recordTokenLaunchPolicyDeniedMetric,
  recordTokenLaunchPrepareMetric,
  recordTokenLaunchSimulationMetric,
} from "./token-launch-telemetry.js";

const prepareTokenLaunchSchema = tokenLaunchFormSchema.extend({
  source: z.enum(["chat", "direct_ui"]).default("direct_ui"),
  sourceReference: z.string().max(200).optional(),
});

export type PrepareTokenLaunchInput = z.input<typeof prepareTokenLaunchSchema>;

const listTokenLaunchSchema = z
  .object({
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    wallet: z.string().optional(),
  })
  .strict();

export type ListTokenLaunchInput = z.input<typeof listTokenLaunchSchema>;

export const workspaceCommunityTokenSchema = z
  .object({
    chainId: z.literal(TOKEN_LAUNCH_CHAIN_ID),
    address: z.custom<Address>((value) => typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value)),
    name: z.string(),
    symbol: z.string(),
    isWatchlisted: z.boolean(),
    classification: z
      .object({
        assetType: z.literal("erc20_community_token"),
        verification: z.literal("factory_attested"),
        issuerVerification: z.literal("unverified"),
        officialRobinhoodAsset: z.literal(false),
        origin: z.literal("archer_uniswap_instant_launch"),
      })
      .strict(),
  })
  .strict();

export type WorkspaceCommunityToken = z.infer<typeof workspaceCommunityTokenSchema>;

export const tokenLaunchWarnings = [
  "The selected InstantLaunchStrategy requires exactly one billion 18-decimal tokens and distributes the full supply.",
  "The creator receives no initial token allocation; all tokens enter the selected strategy's liquidity position.",
  "The LP position is permanently held by the selected FeeSplitter contract.",
  "The opening tick and fee routing are immutable properties of the selected strategy deployment.",
  "Trading may be extremely volatile and demand is not guaranteed.",
  "Other users and bots may trade immediately; Instant Launch has no auction or anti-sniping protection.",
  "Creator fees do not guarantee income and change who owns the right to claim part of collected LP fees.",
  "This is an unverified community ERC-20, not a Robinhood listing, stock token, or official Robinhood asset.",
  "Third-party wallets, explorers, GMGN, and token lists may not index or display the token.",
  "A confirmed launch is irreversible.",
] as const;

const tokenLaunchAddressSchema = z.custom<Address>(
  (value) => typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value),
);
const tokenLaunchHexSchema = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value),
);
const tokenLaunchIntegerSchema = z.string().regex(/^\d+$/);
const tokenLaunchSimulationEvidenceSchema = z
  .object({
    gasEstimate: tokenLaunchIntegerSchema.optional(),
    gasLimit: tokenLaunchIntegerSchema.optional(),
    estimatedCostWei: tokenLaunchIntegerSchema.optional(),
    feeData: z
      .object({
        maxFeePerGas: tokenLaunchIntegerSchema.optional(),
        maxPriorityFeePerGas: tokenLaunchIntegerSchema.optional(),
      })
      .optional(),
  })
  .passthrough();

export const tokenLaunchViewSchema = z
  .object({
    type: z.enum(["token_launch_preview", "token_launch_status"]),
    launchId: z.string().uuid(),
    transactionPlanId: z.string().uuid().nullable(),
    status: z.enum(schema.tokenLaunchStatusEnum.enumValues),
    requiresUserConfirmation: z.boolean(),
    chain: z
      .object({
        id: z.literal(TOKEN_LAUNCH_CHAIN_ID),
        name: z.literal("Robinhood Chain"),
        explorerUrl: z.url(),
      })
      .strict(),
    wallet: tokenLaunchAddressSchema,
    token: z
      .object({
        name: z.string(),
        symbol: z.string(),
        totalSupply: z.string(),
        totalSupplyRaw: tokenLaunchIntegerSchema,
        decimals: z.number().int().min(0).max(255),
        predictedAddress: tokenLaunchAddressSchema.nullable(),
        metadata: tokenLaunchMetadataSchema,
        classification: z.literal("unverified_community_erc20"),
      })
      .strict(),
    pool: z
      .object({
        id: tokenLaunchHexSchema.nullable(),
        key: tokenLaunchPoolKeySchema.nullable(),
        quoteCurrency: z.literal("native ETH"),
        feeBps: z.number().min(0),
        lpPermanentlyLocked: z.literal(true),
        creatorInitialAllocation: z.literal("0"),
      })
      .strict(),
    creatorFees: z
      .object({
        enabled: z.boolean(),
        beneficiary: tokenLaunchAddressSchema.nullable(),
        beneficiaryVault: tokenLaunchAddressSchema.nullable(),
        beneficiaryTokenId: tokenLaunchIntegerSchema.nullable(),
        currentOwner: tokenLaunchAddressSchema.nullable(),
        claimableNativeWei: tokenLaunchIntegerSchema.nullable(),
        claimableTokenRaw: tokenLaunchIntegerSchema.nullable(),
        ownershipStatus: z.enum(["not_applicable", "pending_registration", "registered", "read_unavailable"]),
        beneficiaryMode: z.enum(["none", "canonical_transferable_nft", "custom_contract"]),
        nativeFeeShareBps: z.number().int().min(0).max(10_000),
        tokenFeeShareBps: z.number().int().min(0).max(10_000),
        feeSplits: z.array(z.object({
          recipient: tokenLaunchAddressSchema,
          nativeBps: z.number().int().min(0).max(10_000),
          tokenBps: z.number().int().min(0).max(10_000),
          useCallback: z.boolean(),
        }).strict()),
        claimRequiresCurrentNftOwner: z.boolean(),
        feeCollectionPermissionless: z.literal(true),
        termsSummary: z.string(),
      })
      .strict(),
    strategy: z
      .object({
        label: z.string(),
        address: tokenLaunchAddressSchema,
        feeSplitter: tokenLaunchAddressSchema,
        source: z.enum(["canonical", "user_deployed"]),
        initialTick: z.number().int(),
        lpFeePips: z.number().int(),
        tickSpacing: z.number().int(),
      })
      .strict(),
    transactionTarget: z
      .object({
        label: z.literal("Verified Uniswap LiquidityLauncher"),
        address: tokenLaunchAddressSchema,
      })
      .strict(),
    gas: z
      .object({
        estimatedUnits: z.string().nullable(),
        gasLimit: z.string().nullable(),
        gasLimitMarginBps: z.literal(GAS_LIMIT_MARGIN_BPS),
        maxFeePerGasWei: z.string().nullable(),
        maxPriorityFeePerGasWei: z.string().nullable(),
        worstCaseNativeCostWei: z.string().nullable(),
        balanceReserveWei: z.string(),
        requiredBalanceWei: z.string().nullable(),
      })
      .strict(),
    transactionHash: tokenLaunchHexSchema.nullable(),
    receipt: z
      .object({ blockNumber: z.string().regex(/^\d+$/), blockHash: tokenLaunchHexSchema })
      .strict()
      .nullable(),
    planExpiresAt: z.string().datetime().nullable(),
    lastChecked: z
      .object({ blockNumber: z.string().regex(/^\d+$/).nullable(), at: z.string().datetime().nullable() })
      .strict(),
    error: z.object({ code: z.string(), summary: z.string() }).strict().nullable(),
    workspaceAsset: z.object({ added: z.boolean(), isRecent: z.boolean(), isWatchlisted: z.boolean() }).strict(),
    warnings: z.array(z.string()).readonly(),
    createdAt: z.string().datetime(),
    preparedAt: z.string().datetime().nullable(),
    submittedAt: z.string().datetime().nullable(),
    confirmedAt: z.string().datetime().nullable(),
    finalizedAt: z.string().datetime().nullable(),
  })
  .strict();

export type TokenLaunchView = z.infer<typeof tokenLaunchViewSchema>;

function metadataFor(form: TokenLaunchForm) {
  return tokenLaunchMetadataSchema.parse({
    description: form.description,
    website: form.website,
    image: form.image,
    extraData: form.metadataExtraData,
  });
}

function stableStrategySnapshot(snapshot: TokenLaunchStrategySnapshot) {
  const stable: Partial<TokenLaunchStrategySnapshot> = { ...snapshot };
  delete stable.attestedBlockNumber;
  delete stable.attestedBlockHash;
  return stable;
}

function deploymentFingerprint(snapshot: TokenLaunchStrategySnapshot): Hex {
  return domainHashedHex("archer:token-launch:deployment:v2:", {
    registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
    strategy: stableStrategySnapshot(snapshot),
  }) as Hex;
}

function validationError(error: ZodError): TokenLaunchError {
  const path = error.issues[0]?.path[0];
  if (path === "name") return tokenLaunchError("INVALID_TOKEN_NAME");
  if (path === "symbol") return tokenLaunchError("INVALID_TOKEN_SYMBOL");
  if (path === "feeBeneficiary" || path === "creatorFeesEnabled") {
    return tokenLaunchError("INVALID_FEE_BENEFICIARY");
  }
  return tokenLaunchError("INVALID_METADATA_URL");
}

function tokenLaunchWarningsFor(snapshot: TokenLaunchStrategySnapshot): readonly string[] {
  if (!snapshot.beneficiaryVaultEnabled) {
    return [...tokenLaunchWarnings, "This strategy has no beneficiary vault; its configured fee splits are immutable."];
  }
  if (snapshot.beneficiaryNftStandard) {
    return [
      ...tokenLaunchWarnings,
      "The canonical transferable Fee Beneficiary NFT controls the vault claim right; transferring it transfers that right.",
      `The beneficiary-vault split is ${snapshot.beneficiaryNativeBps / 100}% of native fees and ${snapshot.beneficiaryTokenBps / 100}% of token-side fees.`,
    ];
  }
  return [
    ...tokenLaunchWarnings,
    "A custom beneficiary-vault contract is selected. Its ownership and claim semantics are defined by that contract, not Archer.",
  ];
}

function strategySnapshotFor(row: TokenLaunchRow): TokenLaunchStrategySnapshot {
  return tokenLaunchStrategySnapshotSchema.parse(row.strategySnapshot);
}

async function creatorFeeView(row: TokenLaunchRow, includeLiveState: boolean) {
  const snapshot = strategySnapshotFor(row);
  if (!snapshot.beneficiaryVaultEnabled) {
    return {
      enabled: false,
      beneficiary: null,
      beneficiaryVault: null,
      beneficiaryTokenId: null,
      currentOwner: null,
      claimableNativeWei: null,
      claimableTokenRaw: null,
      ownershipStatus: "not_applicable" as const,
      beneficiaryMode: "none" as const,
      nativeFeeShareBps: 0,
      tokenFeeShareBps: 0,
      feeSplits: snapshot.feeSplits,
      claimRequiresCurrentNftOwner: false,
      feeCollectionPermissionless: true as const,
      termsSummary:
        "This strategy has no beneficiary vault. Collected LP fees follow the immutable FeeSplitter shares shown here.",
    };
  }
  const beneficiary = row.feeBeneficiary ? getAddress(row.feeBeneficiary) : null;
  if (!snapshot.beneficiaryNftStandard) {
    return {
      enabled: true,
      beneficiary,
      beneficiaryVault: snapshot.beneficiaryVault,
      beneficiaryTokenId: null,
      currentOwner: null,
      claimableNativeWei: null,
      claimableTokenRaw: null,
      ownershipStatus: "read_unavailable" as const,
      beneficiaryMode: "custom_contract" as const,
      nativeFeeShareBps: snapshot.beneficiaryNativeBps,
      tokenFeeShareBps: snapshot.beneficiaryTokenBps,
      feeSplits: snapshot.feeSplits,
      claimRequiresCurrentNftOwner: false,
      feeCollectionPermissionless: true as const,
      termsSummary:
        "The selected custom beneficiary vault defines beneficiary registration, transfer, and claim behavior. Archer does not assume that it is an NFT vault.",
    };
  }
  const ownershipStatus: "pending_registration" | "read_unavailable" = row.beneficiaryTokenId
    ? "read_unavailable"
    : "pending_registration";
  const pending = {
    enabled: true,
    beneficiary,
    beneficiaryVault: snapshot.beneficiaryVault,
    beneficiaryTokenId: row.beneficiaryTokenId,
    currentOwner: null,
    claimableNativeWei: null,
    claimableTokenRaw: null,
    ownershipStatus,
    beneficiaryMode: "canonical_transferable_nft" as const,
    nativeFeeShareBps: snapshot.beneficiaryNativeBps,
    tokenFeeShareBps: snapshot.beneficiaryTokenBps,
    feeSplits: snapshot.feeSplits,
    claimRequiresCurrentNftOwner: true as const,
    feeCollectionPermissionless: true as const,
    termsSummary:
      `The current owner of the transferable Fee Beneficiary NFT may claim the vault's ${snapshot.beneficiaryNativeBps / 100}% native and ${snapshot.beneficiaryTokenBps / 100}% token-side shares. Fees must first be collected by the permissionless FeeSplitter.`,
  };
  if (!includeLiveState || !row.beneficiaryTokenId || !["confirmed", "finalized"].includes(row.status)) {
    return pending;
  }
  try {
    const state = await readTokenLaunchCreatorFeeState(
      getRobinhoodChainClients().public,
      BigInt(row.beneficiaryTokenId),
      { beneficiaryVault: snapshot.beneficiaryVault, feeSplitter: snapshot.feeSplitter },
    );
    return {
      ...pending,
      currentOwner: state.currentOwner,
      claimableNativeWei: state.claimableNativeWei,
      claimableTokenRaw: state.claimableTokenRaw,
      ownershipStatus: "registered" as const,
    };
  } catch {
    return pending;
  }
}

function preparationError(error: unknown): TokenLaunchError {
  if (error instanceof TokenLaunchError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/already deployed/i.test(message)) return tokenLaunchError("TOKEN_ADDRESS_ALREADY_DEPLOYED");
  if (/beneficiary/i.test(message)) return tokenLaunchError("INVALID_FEE_BENEFICIARY");
  if (/SDK/i.test(message) && /registry|pinned|deployment|constant/i.test(message)) return tokenLaunchError("SDK_REGISTRY_MISMATCH");
  if (/calldata|multicall|factory|supply|metadata|strategy|salt|configuration/i.test(message)) return tokenLaunchError("CALLDATA_INVARIANT_FAILED");
  if (/chain mismatch/i.test(message)) return tokenLaunchError("RPC_CHAIN_MISMATCH");
  return tokenLaunchError("DEPLOYMENT_ATTESTATION_FAILED");
}

async function loadLaunch(userId: string, launchId: string): Promise<TokenLaunchRow> {
  const launch = (
    await db
      .select()
      .from(schema.tokenLaunch)
      .where(and(eq(schema.tokenLaunch.id, launchId), eq(schema.tokenLaunch.userId, userId)))
      .limit(1)
  )[0];
  if (!launch) throw new NotFound("Token launch draft was not found");
  return launch;
}

async function launchView(
  row: TokenLaunchRow,
  type: TokenLaunchView["type"],
  includeLiveCreatorFeeState = false,
): Promise<TokenLaunchView> {
  const snapshot = strategySnapshotFor(row);
  const [intentRows, workspaceAssetRows, creatorFees] = await Promise.all([
    row.transactionPlanId
      ? db
          .select({
            approvalExpiresAt: schema.chainActionIntent.approvalExpiresAt,
            simulationEvidence: schema.chainActionIntent.simulationEvidence,
          })
          .from(schema.chainActionIntent)
          .where(eq(schema.chainActionIntent.id, row.transactionPlanId))
          .limit(1)
      : Promise.resolve([]),
    row.predictedTokenAddress && ["confirmed", "finalized"].includes(row.status)
      ? db
          .select({
            isRecent: schema.workspaceCustomToken.isRecent,
            isWatchlisted: schema.workspaceCustomToken.isWatchlisted,
          })
          .from(schema.workspaceCustomToken)
          .where(
            and(
              eq(schema.workspaceCustomToken.workspaceId, row.workspaceId),
              eq(schema.workspaceCustomToken.chainId, row.chainId),
              eq(schema.workspaceCustomToken.tokenAddress, row.predictedTokenAddress),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    creatorFeeView(row, includeLiveCreatorFeeState),
  ]);
  const intent = intentRows[0];
  const simulationEvidenceResult = tokenLaunchSimulationEvidenceSchema.safeParse(intent?.simulationEvidence);
  const simulationEvidence = simulationEvidenceResult.success ? simulationEvidenceResult.data : null;
  const evidenceEstimatedCost = simulationEvidence?.estimatedCostWei
    ? BigInt(simulationEvidence.estimatedCostWei)
    : null;
  const evidenceFeeCeiling = simulationEvidence?.gasLimit && simulationEvidence.feeData?.maxFeePerGas
    ? BigInt(simulationEvidence.gasLimit) * BigInt(simulationEvidence.feeData.maxFeePerGas)
    : null;
  const evidenceWorstCaseNativeCost = evidenceEstimatedCost !== null && evidenceFeeCeiling !== null
    ? (evidenceEstimatedCost > evidenceFeeCeiling ? evidenceEstimatedCost : evidenceFeeCeiling).toString()
    : (evidenceEstimatedCost ?? evidenceFeeCeiling)?.toString() ?? null;
  const gasEstimatedUnits = row.gasEstimatedUnits ?? simulationEvidence?.gasEstimate ?? null;
  const worstCaseNativeCostWei = row.worstCaseNativeCost ?? evidenceWorstCaseNativeCost;
  const workspaceAsset = workspaceAssetRows[0];
  const balanceReserveWei = getEnv().TOKEN_LAUNCH_GAS_BALANCE_RESERVE_WEI;
  return tokenLaunchViewSchema.parse({
    type,
    launchId: row.id,
    transactionPlanId: row.transactionPlanId,
    status: row.status,
    requiresUserConfirmation: row.status === "awaiting_confirmation",
    chain: {
      id: TOKEN_LAUNCH_CHAIN_ID,
      name: "Robinhood Chain",
      explorerUrl: robinhoodChainNetwork().explorerUrl,
    },
    wallet: getAddress(row.walletAddress),
    token: {
      name: row.tokenName,
      symbol: row.tokenSymbol,
      totalSupply: formatUnits(BigInt(row.totalSupplyRaw), row.tokenDecimals),
      totalSupplyRaw: row.totalSupplyRaw,
      decimals: row.tokenDecimals,
      predictedAddress: row.predictedTokenAddress ? getAddress(row.predictedTokenAddress) : null,
      metadata: {
        description: row.description,
        website: row.website,
        image: row.imageUri,
        extraData: row.metadataExtraData as Hex,
      },
      classification: "unverified_community_erc20",
    },
    pool: {
      id: row.poolId,
      key: row.poolKey,
      quoteCurrency: "native ETH",
      feeBps: row.lpFeePips / 100,
      lpPermanentlyLocked: true,
      creatorInitialAllocation: "0",
    },
    creatorFees,
    strategy: {
      label: `${snapshot.source === "canonical" ? "Canonical" : "User-deployed"} Uniswap InstantLaunchStrategy`,
      address: snapshot.strategy,
      feeSplitter: snapshot.feeSplitter,
      source: snapshot.source,
      initialTick: snapshot.initialTick,
      lpFeePips: snapshot.lpFee,
      tickSpacing: snapshot.tickSpacing,
    },
    transactionTarget: {
      label: "Verified Uniswap LiquidityLauncher",
      address: tokenLaunchComponent("launcher").address,
    },
    gas: {
      estimatedUnits: gasEstimatedUnits,
      gasLimit: simulationEvidence?.gasLimit ?? null,
      gasLimitMarginBps: GAS_LIMIT_MARGIN_BPS,
      maxFeePerGasWei: simulationEvidence?.feeData?.maxFeePerGas ?? null,
      maxPriorityFeePerGasWei: simulationEvidence?.feeData?.maxPriorityFeePerGas ?? null,
      worstCaseNativeCostWei,
      balanceReserveWei,
      requiredBalanceWei: worstCaseNativeCostWei
        ? (BigInt(worstCaseNativeCostWei) + BigInt(balanceReserveWei)).toString()
        : null,
    },
    transactionHash: row.transactionHash,
    receipt:
      row.receiptBlockNumber !== null && row.receiptBlockHash
        ? { blockNumber: row.receiptBlockNumber.toString(), blockHash: row.receiptBlockHash }
        : null,
    planExpiresAt: intent?.approvalExpiresAt?.toISOString() ?? null,
    lastChecked: {
      blockNumber: row.lastCheckedBlockNumber?.toString() ?? null,
      at: row.lastCheckedAt?.toISOString() ?? null,
    },
    error: row.errorCode ? { code: row.errorCode, summary: row.errorSummary ?? "The launch could not continue." } : null,
    workspaceAsset: {
      added: Boolean(workspaceAsset),
      isRecent: workspaceAsset?.isRecent ?? false,
      isWatchlisted: workspaceAsset?.isWatchlisted ?? false,
    },
    warnings: tokenLaunchWarningsFor(snapshot),
    createdAt: row.createdAt.toISOString(),
    preparedAt: row.preparedAt?.toISOString() ?? null,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    finalizedAt: row.finalizedAt?.toISOString() ?? null,
  });
}

async function createSaltedDraft(
  userId: string,
  wallet: Address,
  form: TokenLaunchForm & { source: "chat" | "direct_ui"; sourceReference?: string | undefined },
  snapshot: TokenLaunchStrategySnapshot,
): Promise<{ row: TokenLaunchRow; created: boolean }> {
  const env = getEnv();
  const metadata = metadataFor(form);
  const encodedMetadata = tokenLaunchSdk().encodeTokenData(metadata);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`token-launch-prepare:${userId}`}, 0))`);
    const existing = (
      await tx
        .select()
        .from(schema.tokenLaunch)
        .where(and(eq(schema.tokenLaunch.workspaceId, userId), eq(schema.tokenLaunch.clientRequestId, form.clientRequestId)))
        .limit(1)
    )[0];
    if (existing) {
      const same =
        existing.walletAddress.toLowerCase() === wallet.toLowerCase() &&
        existing.tokenName === form.name &&
        existing.tokenSymbol === form.symbol &&
        existing.description === form.description &&
        existing.website === form.website &&
        existing.imageUri === form.image &&
        existing.metadataExtraData.toLowerCase() === form.metadataExtraData.toLowerCase() &&
        isAddressEqual(getAddress(existing.strategyAddress), snapshot.strategy) &&
        existing.creatorFeesEnabled === snapshot.beneficiaryVaultEnabled &&
        (existing.feeBeneficiary?.toLowerCase() ?? null) ===
          (form.feeBeneficiary?.toLowerCase() ?? null);
      if (!same) throw tokenLaunchError("PLAN_MUTATED");
      return { row: existing, created: false };
    }
    const salt = form.userSalt ?? bytesToHex(randomBytes(32));
    const [inserted] = await tx
      .insert(schema.tokenLaunch)
      .values({
        workspaceId: userId,
        userId,
        clientRequestId: form.clientRequestId,
        chainId: TOKEN_LAUNCH_CHAIN_ID,
        walletAddress: wallet,
        status: "draft",
        protocol: TOKEN_LAUNCH_PROTOCOL,
        registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
        deploymentFingerprint: deploymentFingerprint(snapshot),
        strategyVariant: snapshot.source === "user_deployed"
          ? "user_deployed"
          : snapshot.beneficiaryVaultEnabled ? "canonical_fees_on" : "canonical_fees_off",
        tokenName: form.name,
        tokenSymbol: form.symbol,
        description: form.description,
        website: form.website,
        imageUri: form.image,
        metadataExtraData: form.metadataExtraData,
        metadataEncodedHash: keccak256(encodedMetadata),
        creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
        feeBeneficiary: form.feeBeneficiary ?? null,
        strategyAddress: snapshot.strategy,
        feeSplitterAddress: snapshot.feeSplitter,
        beneficiaryVaultAddress: snapshot.beneficiaryVault,
        strategySnapshot: snapshot,
        feeSplits: snapshot.feeSplits,
        beneficiaryNativeBps: snapshot.beneficiaryNativeBps,
        beneficiaryTokenBps: snapshot.beneficiaryTokenBps,
        totalSupplyRaw: snapshot.totalSupplyRaw,
        tokenDecimals: snapshot.decimals,
        lpFeePips: snapshot.lpFee,
        tickSpacing: snapshot.tickSpacing,
        initialTick: snapshot.initialTick,
        salt,
        termsVersion: env.TOKEN_LAUNCH_TERMS_VERSION,
        source: form.source,
        sourceReference: form.sourceReference,
      })
      .onConflictDoNothing({ target: [schema.tokenLaunch.workspaceId, schema.tokenLaunch.clientRequestId] })
      .returning();
    if (!inserted) throw new Conflict("The idempotent launch draft could not be created");
    await tx.insert(schema.tokenLaunchStateEvent).values({
      tokenLaunchId: inserted.id,
      workspaceId: userId,
      fromStatus: null,
      toStatus: "draft",
      stateVersion: inserted.stateVersion,
      reasonCode: "draft_created",
    });
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: form.source === "chat" ? "agent" : "user",
      eventType: "token_launch.draft_created",
      entityType: "token_launch",
      entityId: inserted.id,
      metadataRedacted: {
        workspaceId: userId,
        chainId: TOKEN_LAUNCH_CHAIN_ID,
        wallet,
        name: form.name,
        symbol: form.symbol,
        metadataHash: keccak256(encodedMetadata),
        creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
        feeBeneficiary: form.feeBeneficiary ?? null,
        strategy: snapshot.strategy,
        feeSplitter: snapshot.feeSplitter,
        feeSplits: snapshot.feeSplits,
        initialTick: snapshot.initialTick,
        termsVersion: env.TOKEN_LAUNCH_TERMS_VERSION,
      },
    });
    return { row: inserted, created: true };
  });
}

async function failPreparation(row: TokenLaunchRow, error: TokenLaunchError, status: "preparation_blocked" | "simulation_failed"): Promise<void> {
  if (row.status !== "preparing") return;
  await transitionTokenLaunch({
    id: row.id,
    userId: row.userId,
    from: ["preparing"],
    to: status,
    reasonCode: error.code,
    patch: { errorCode: error.code, errorSummary: error.message },
  }).catch(() => undefined);
}

async function prepareTokenLaunchImpl(userId: string, rawInput: PrepareTokenLaunchInput): Promise<TokenLaunchView> {
  const env = getEnv();
  const policy = await currentChainPolicy(userId);
  if (!policy.mainnetEnabled) throw tokenLaunchError("CHAIN_POLICY_DENIED");
  const executionAccount = await resolveExternalWalletExecutionAccount(userId, TOKEN_LAUNCH_CHAIN_ID);
  if (!executionAccount) throw tokenLaunchError("WALLET_ACCOUNT_MISMATCH");
  const wallet = getAddress(executionAccount.address);
  let form: z.output<typeof prepareTokenLaunchSchema>;
  try {
    form = prepareTokenLaunchSchema.parse(rawInput);
  } catch (error) {
    if (error instanceof ZodError) throw validationError(error);
    throw error;
  }
  const network = robinhoodChainNetwork();
  const client = getRobinhoodChainClients().public;
  let snapshot: TokenLaunchStrategySnapshot;
  try {
    await attestTokenLaunchDeployment(client, { cacheMs: env.TOKEN_LAUNCH_ATTESTATION_CACHE_SECONDS * 1_000 });
    const selectedStrategy = getAddress(
      form.strategyAddress ?? (form.creatorFeesEnabled
        ? TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.strategy
        : TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.strategy),
    );
    snapshot = await attestCompatibleInstantLaunchStrategy(client, selectedStrategy);
    await recordTokenLaunchAttestationMetric("success", "all").catch(() => undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const component = /SDK|registry/i.test(message)
      ? "sdk"
      : /chain mismatch|unsupported chain/i.test(message)
        ? "chain"
        : /bytecode|code hash|no bytecode/i.test(message)
          ? "bytecode"
          : "strategy";
    await recordTokenLaunchAttestationMetric("failure", component).catch(() => undefined);
    throw preparationError(error);
  }
  let feeBeneficiary: Address | undefined;
  if (snapshot.beneficiaryVaultEnabled) {
    try {
      feeBeneficiary = getAddress(form.feeBeneficiary ?? wallet);
      if (
        isAddressEqual(feeBeneficiary, TOKEN_LAUNCH_NATIVE_CURRENCY) ||
        isAddressEqual(feeBeneficiary, snapshot.launcher)
      ) {
        throw new Error("Invalid beneficiary");
      }
    } catch {
      throw tokenLaunchError("INVALID_FEE_BENEFICIARY");
    }
  }
  form = {
    ...form,
    creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
    strategyAddress: snapshot.strategy,
    feeBeneficiary,
  };

  const draft = await createSaltedDraft(userId, wallet, form, snapshot);
  if (!draft.created || draft.row.status !== "draft") return launchView(draft.row, draft.row.transactionPlanId ? "token_launch_preview" : "token_launch_status");

  let preparing = await transitionTokenLaunch({ id: draft.row.id, userId, from: ["draft"], to: "preparing", reasonCode: "preparation_started" });
  try {
    const canonical = tokenLaunchCanonicalRequestSchema.parse({
      workspaceId: userId,
      userId,
      clientRequestId: form.clientRequestId,
      chainId: TOKEN_LAUNCH_CHAIN_ID,
      wallet,
      name: form.name,
      symbol: form.symbol,
      description: form.description,
      website: form.website,
      image: form.image,
      creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
      ...(feeBeneficiary ? { feeBeneficiary } : {}),
      strategyAddress: snapshot.strategy,
      userSalt: preparing.salt,
      metadataExtraData: form.metadataExtraData,
    });
    let build;
    let verified;
    try {
      build = await buildTokenLaunch(client, canonical, preparing.salt as Hex, snapshot);
      verified = verifyTokenLaunchCalldata({ request: canonical, build, salt: preparing.salt as Hex, metadata: metadataFor(form) });
    } catch (error) {
      throw preparationError(error);
    }
    const plan: ExecutionPlan = {
      type: "transaction",
      chainId: TOKEN_LAUNCH_CHAIN_ID,
      from: wallet,
      to: build.to,
      value: 0n,
      data: build.data,
    };
    const planExpiresAt = new Date(Date.now() + env.TOKEN_LAUNCH_PLAN_TTL_SECONDS * 1_000);
    const intent = await db.transaction(async (tx) => {
      const createdIntent = await createChainActionIntentInTransaction(tx, userId, {
        chainId: TOKEN_LAUNCH_CHAIN_ID,
        executionAccountId: executionAccount.id,
        actionClass: "token_launch",
        kind: "instant_token_launch",
        protocol: TOKEN_LAUNCH_PROTOCOL,
        target: build.to,
        plan,
        quote: {
          provider: "uniswap_liquidity_launcher_sdk",
          payload: {
            launchId: preparing.id,
            registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
            predictedTokenAddress: build.predictedTokenAddress,
            semanticPlanHash: verified.semanticDigest,
            poolId: build.poolId,
            creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
            beneficiaryMode: snapshot.beneficiaryNftStandard ? "canonical_transferable_nft" : snapshot.beneficiaryVaultEnabled ? "custom_contract" : "none",
            feeBeneficiary: feeBeneficiary ?? null,
            strategyVariant: verified.strategyVariant,
            strategy: verified.strategy,
            feeSplitter: verified.feeSplitter,
            beneficiaryVault: snapshot.beneficiaryVault,
            beneficiaryNativeBps: snapshot.beneficiaryNativeBps,
            beneficiaryTokenBps: snapshot.beneficiaryTokenBps,
            feeSplits: snapshot.feeSplits,
            initialTick: snapshot.initialTick,
          },
          expiresAt: planExpiresAt,
        },
        source: form.source,
        clientIdempotencyKey: `token-launch:${form.clientRequestId}`,
        originSurface: "launchpad",
        originMetadata: {
          launchId: preparing.id,
          registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
          semanticPlanHash: verified.semanticDigest,
          predictedTokenAddress: build.predictedTokenAddress,
          creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
          beneficiaryMode: snapshot.beneficiaryNftStandard ? "canonical_transferable_nft" : snapshot.beneficiaryVaultEnabled ? "custom_contract" : "none",
          feeBeneficiary: feeBeneficiary ?? null,
          strategyVariant: verified.strategyVariant,
          strategy: verified.strategy,
          feeSplitter: verified.feeSplitter,
          beneficiaryVault: snapshot.beneficiaryVault,
          beneficiaryNativeBps: snapshot.beneficiaryNativeBps,
          beneficiaryTokenBps: snapshot.beneficiaryTokenBps,
          feeSplits: snapshot.feeSplits,
          initialTick: snapshot.initialTick,
        },
      });
      preparing = await transitionTokenLaunchInTransaction(tx, {
        id: preparing.id,
        userId,
        from: ["preparing"],
        to: "preparing",
        reasonCode: "plan_persisted",
        patch: {
          transactionPlanId: createdIntent.id,
          predictedTokenAddress: build.predictedTokenAddress,
          semanticPlanHash: verified.semanticDigest,
          poolId: build.poolId,
          poolKey: {
            currency0: build.poolKey.currency0,
            currency1: build.poolKey.currency1,
            fee: build.poolKey.fee,
            tickSpacing: build.poolKey.tickSpacing,
            hooks: build.poolKey.hooks,
          },
        },
      });
      return createdIntent;
    });

    const prepared = await prepareChainAction(userId, intent.id, { network, executionAccountAddress: wallet });
    if (prepared.status === "policy_denied") {
      await recordTokenLaunchSimulationMetric("failure", "policy").catch(() => undefined);
      throw tokenLaunchError("CHAIN_POLICY_DENIED");
    }
    if (prepared.status === "simulation_failed") {
      await recordTokenLaunchSimulationMetric("failure", "reverted").catch(() => undefined);
      throw tokenLaunchError("SIMULATION_REVERTED");
    }
    if (prepared.status !== "awaiting_approval") throw tokenLaunchError("CALLDATA_INVARIANT_FAILED");
    const evidence = prepared.intent.simulationEvidence as {
      blockNumber?: string;
      blockHash?: string;
      gasEstimate?: string;
      gasLimit?: string;
      estimatedCostWei?: string;
      feeData?: { maxFeePerGas?: string; maxPriorityFeePerGas?: string };
      simulatedAt?: string;
    } | null;
    if (!evidence?.gasEstimate || !evidence.gasLimit || !evidence.feeData?.maxFeePerGas) {
      await recordTokenLaunchSimulationMetric("failure", "gas").catch(() => undefined);
      throw tokenLaunchError("GAS_ESTIMATION_FAILED");
    }
    const gasUnits = BigInt(evidence.gasEstimate);
    const feeCeiling = BigInt(evidence.gasLimit) * BigInt(evidence.feeData.maxFeePerGas);
    const estimatedCost = evidence.estimatedCostWei ? BigInt(evidence.estimatedCostWei) : feeCeiling;
    const worstCaseNativeCost = estimatedCost > feeCeiling ? estimatedCost : feeCeiling;
    const requiredBalance = worstCaseNativeCost + BigInt(env.TOKEN_LAUNCH_GAS_BALANCE_RESERVE_WEI);
    const now = new Date();
    preparing = await transitionTokenLaunch({
      id: preparing.id,
      userId,
      from: ["preparing"],
      to: "preparing",
      reasonCode: "simulation_evidence_recorded",
      patch: {
        simulationBlockNumber: evidence.blockNumber ? BigInt(evidence.blockNumber) : null,
        simulationBlockHash: evidence.blockHash ?? null,
        simulationCheckedAt: evidence.simulatedAt ? new Date(evidence.simulatedAt) : now,
        gasEstimatedUnits: gasUnits.toString(),
        worstCaseNativeCost: worstCaseNativeCost.toString(),
      },
    });
    const balance = await client.getBalance({ address: wallet });
    if (balance < requiredBalance) {
      await recordTokenLaunchSimulationMetric("failure", "balance").catch(() => undefined);
      await db
        .update(schema.chainActionIntent)
        .set({ status: "simulation_failed", errorCode: "insufficient_gas_balance", errorMessage: "Insufficient native balance", updatedAt: new Date() })
        .where(and(eq(schema.chainActionIntent.id, intent.id), eq(schema.chainActionIntent.status, "awaiting_approval")));
      throw tokenLaunchError("INSUFFICIENT_GAS_BALANCE");
    }
    await recordTokenLaunchSimulationMetric("success", "none").catch(() => undefined);
    const ready = await transitionTokenLaunch({
      id: preparing.id,
      userId,
      from: ["preparing"],
      to: "awaiting_confirmation",
      reasonCode: "simulation_succeeded",
      patch: {
        errorCode: null,
        errorSummary: null,
        preparedAt: now,
      },
    });
    return launchView(ready, "token_launch_preview");
  } catch (error) {
    const safe = preparationError(error);
    await failPreparation(preparing, safe, safe.code === "SIMULATION_REVERTED" || safe.code === "GAS_ESTIMATION_FAILED" || safe.code === "INSUFFICIENT_GAS_BALANCE" ? "simulation_failed" : "preparation_blocked");
    throw safe;
  }
}

export async function prepareTokenLaunch(userId: string, rawInput: PrepareTokenLaunchInput): Promise<TokenLaunchView> {
  const startedAt = performance.now();
  const variant = rawInput.strategyAddress
    ? "user_selected" as const
    : rawInput.creatorFeesEnabled === true ? "creator_fees_on" as const : "creator_fees_off" as const;
  try {
    const result = await prepareTokenLaunchImpl(userId, rawInput);
    await recordTokenLaunchPrepareMetric("success", (performance.now() - startedAt) / 1_000, variant).catch(() => undefined);
    return result;
  } catch (error) {
    if (error instanceof TokenLaunchError) {
      const reason =
        error.code === "WALLET_ACCOUNT_MISMATCH" || error.code === "WALLET_CHAIN_MISMATCH"
          ? "wallet"
          : error.code === "CHAIN_POLICY_DENIED"
            ? "policy"
            : null;
      if (reason) await recordTokenLaunchPolicyDeniedMetric(reason).catch(() => undefined);
    }
    await recordTokenLaunchPrepareMetric("error", (performance.now() - startedAt) / 1_000, variant).catch(() => undefined);
    throw error;
  }
}

export async function getTokenLaunchStatus(userId: string, launchId: string): Promise<TokenLaunchView> {
  return launchView(await loadLaunch(userId, launchId), "token_launch_status", true);
}

export async function quoteTokenLaunchBuy(
  userId: string,
  launchId: string,
  exactAmountInWei: string,
): Promise<{ amountInWei: string; amountOutRaw: string; gasEstimate: string; quotedAt: string; source: "uniswap_v4_quoter" }> {
  if (!/^[1-9]\d{0,77}$/.test(exactAmountInWei)) throw new Conflict("Quote amount must be a positive base-unit integer");
  const row = await loadLaunch(userId, launchId);
  if (!row.predictedTokenAddress || !["confirmed", "finalized"].includes(row.status)) {
    throw new Conflict("On-chain quotes are available after the launch is confirmed");
  }
  const token = getAddress(row.predictedTokenAddress);
  const poolKey = tokenLaunchPoolKeySchema.safeParse(row.poolKey);
  if (!poolKey.success || !row.poolId) {
    throw new Conflict("The persisted launch pool failed integrity validation");
  }
  const expectedPoolKey = tokenLaunchSdk().getInstantLaunchPoolKey(token, poolKey.data.tickSpacing);
  const exactPoolKey =
    expectedPoolKey.currency0 === poolKey.data.currency0 &&
    expectedPoolKey.currency1 === poolKey.data.currency1 &&
    expectedPoolKey.fee === poolKey.data.fee &&
    expectedPoolKey.tickSpacing === poolKey.data.tickSpacing &&
    expectedPoolKey.hooks === poolKey.data.hooks;
  const expectedPoolId = tokenLaunchSdk().getInstantLaunchPoolId(token, poolKey.data.tickSpacing);
  if (!exactPoolKey || expectedPoolId.toLowerCase() !== row.poolId.toLowerCase()) {
    throw new Conflict("The persisted launch pool failed integrity validation");
  }
  const result = await tokenLaunchSdk().quoteInstantLaunchBuy(getRobinhoodChainClients().public, {
    v4Quoter: TOKEN_LAUNCH_DEPLOYMENT.components["quoter"]!.address,
    token: poolKey.data.currency1,
    exactAmountInWei: BigInt(exactAmountInWei),
    tickSpacing: poolKey.data.tickSpacing,
  });
  return {
    amountInWei: exactAmountInWei,
    amountOutRaw: result.amountOut.toString(),
    gasEstimate: result.gasEstimate.toString(),
    quotedAt: new Date().toISOString(),
    source: "uniswap_v4_quoter",
  };
}

export async function setTokenLaunchWatchlist(
  userId: string,
  launchId: string,
  isWatchlisted: boolean,
): Promise<{ launchId: string; isWatchlisted: boolean }> {
  const row = await loadLaunch(userId, launchId);
  if (!row.predictedTokenAddress || !["confirmed", "finalized"].includes(row.status)) {
    throw new Conflict("A token can be added to the workspace after confirmation");
  }
  await db
    .insert(schema.workspaceCustomToken)
    .values({
      workspaceId: row.workspaceId,
      chainId: row.chainId,
      tokenAddress: getAddress(row.predictedTokenAddress),
      sourceLaunchId: row.id,
      addedByUserId: userId,
      isRecent: true,
      isWatchlisted,
    })
    .onConflictDoUpdate({
      target: [schema.workspaceCustomToken.workspaceId, schema.workspaceCustomToken.chainId, schema.workspaceCustomToken.tokenAddress],
      set: { isWatchlisted, updatedAt: new Date() },
    });
  return { launchId, isWatchlisted };
}

export async function findWorkspaceCommunityTokens(userId: string, query: string): Promise<WorkspaceCommunityToken[]> {
  const normalized = query.trim();
  if (!normalized || normalized.length > 100) return [];
  const addressQuery = /^0x[0-9a-fA-F]{40}$/.test(normalized) ? normalized : undefined;
  const rows = await db
    .select({
      chainId: schema.chainTokenRegistryEntry.chainId,
      address: schema.chainTokenRegistryEntry.address,
      name: schema.chainTokenRegistryEntry.name,
      symbol: schema.chainTokenRegistryEntry.symbol,
      metadata: schema.chainTokenRegistryEntry.metadata,
      isWatchlisted: schema.workspaceCustomToken.isWatchlisted,
    })
    .from(schema.workspaceCustomToken)
    .innerJoin(
      schema.chainTokenRegistryEntry,
      and(
        eq(schema.chainTokenRegistryEntry.chainId, schema.workspaceCustomToken.chainId),
        eq(schema.chainTokenRegistryEntry.address, schema.workspaceCustomToken.tokenAddress),
      ),
    )
    .where(
      and(
        eq(schema.workspaceCustomToken.workspaceId, userId),
        addressQuery
          ? eq(schema.chainTokenRegistryEntry.address, getAddress(addressQuery))
          : or(
              ilike(schema.chainTokenRegistryEntry.name, `%${normalized.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`),
              ilike(schema.chainTokenRegistryEntry.symbol, normalized),
            ),
      ),
    )
    .orderBy(desc(schema.workspaceCustomToken.updatedAt))
    .limit(20);
  return rows.map((row) => {
    const metadata = row.metadata ?? {};
    return workspaceCommunityTokenSchema.parse({
      chainId: row.chainId,
      address: row.address,
      name: row.name,
      symbol: row.symbol,
      isWatchlisted: row.isWatchlisted,
      classification: {
        assetType: metadata["assetType"],
        verification: metadata["verification"],
        issuerVerification: metadata["issuerVerification"],
        officialRobinhoodAsset: metadata["officialRobinhoodAsset"],
        origin: metadata["origin"],
      },
    });
  });
}

type Cursor = { createdAt: string; id: string };

function decodeCursor(value: string | undefined): Cursor | undefined {
  if (!value) return undefined;
  try {
    return z.object({ createdAt: z.string().datetime(), id: z.string().uuid() }).parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch {
    throw new Conflict("Invalid token launch cursor");
  }
}

function encodeCursor(row: TokenLaunchRow): string {
  return Buffer.from(JSON.stringify({ createdAt: row.createdAt.toISOString(), id: row.id }), "utf8").toString("base64url");
}

export async function listTokenLaunches(
  userId: string,
  rawInput: ListTokenLaunchInput = {},
): Promise<{ items: TokenLaunchView[]; nextCursor: string | null }> {
  const input = listTokenLaunchSchema.parse(rawInput);
  const cursor = decodeCursor(input.cursor);
  const wallet = input.wallet ? getAddress(input.wallet) : undefined;
  const cursorWhere = cursor
    ? or(
        lt(schema.tokenLaunch.createdAt, new Date(cursor.createdAt)),
        and(eq(schema.tokenLaunch.createdAt, new Date(cursor.createdAt)), lt(schema.tokenLaunch.id, cursor.id)),
      )
    : undefined;
  const rows = await db
    .select()
    .from(schema.tokenLaunch)
    .where(
      and(
        eq(schema.tokenLaunch.workspaceId, userId),
        wallet ? eq(schema.tokenLaunch.walletAddress, wallet) : undefined,
        cursorWhere,
      ),
    )
    .orderBy(desc(schema.tokenLaunch.createdAt), desc(schema.tokenLaunch.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  return {
    items: await Promise.all(page.map((row) => launchView(row, "token_launch_status"))),
    nextCursor: rows.length > input.limit && page.at(-1) ? encodeCursor(page.at(-1)!) : null,
  };
}

export async function cancelTokenLaunchDraft(userId: string, launchId: string): Promise<TokenLaunchView> {
  const row = await loadLaunch(userId, launchId);
  const cancellable: TokenLaunchStatus[] = ["draft", "preparing", "awaiting_confirmation", "preparation_blocked", "simulation_failed", "expired", "submission_failed", "dropped"];
  if (!cancellable.includes(row.status) || row.transactionHash) throw new Conflict("This launch can no longer be cancelled");
  const intent = row.transactionPlanId
    ? (
        await db
          .select({ txHash: schema.chainActionIntent.txHash })
          .from(schema.chainActionIntent)
          .where(and(eq(schema.chainActionIntent.id, row.transactionPlanId), eq(schema.chainActionIntent.userId, userId)))
          .limit(1)
      )[0]
    : undefined;
  if (intent?.txHash) throw new Conflict("This launch has a reported wallet transaction and must finish reconciliation");
  if (row.transactionPlanId && row.status === "awaiting_confirmation") {
    await rejectChainAction(userId, row.transactionPlanId);
    return launchView(await loadLaunch(userId, launchId), "token_launch_status");
  }
  const cancelled = await transitionTokenLaunch({
    id: row.id,
    userId,
    from: [row.status],
    to: "cancelled",
    reasonCode: "cancelled_by_user",
  });
  return launchView(cancelled, "token_launch_status");
}

export async function acknowledgeTokenLaunchTerms(
  userId: string,
  transactionPlanId: string,
  creatorFeeTermsAccepted = false,
): Promise<{ acknowledged: true; termsVersion: string; acceptedAt: string }> {
  const row = (
    await db
      .select()
      .from(schema.tokenLaunch)
      .where(and(eq(schema.tokenLaunch.userId, userId), eq(schema.tokenLaunch.transactionPlanId, transactionPlanId)))
      .limit(1)
  )[0];
  if (!row) throw new NotFound("Token launch plan was not found");
  if (row.status !== "awaiting_confirmation") throw tokenLaunchError(row.status === "expired" ? "PLAN_EXPIRED" : "PLAN_MUTATED");
  if (row.creatorFeesEnabled && !creatorFeeTermsAccepted) {
    throw tokenLaunchError("TERMS_ACKNOWLEDGEMENT_REQUIRED");
  }
  const termsVersion = getEnv().TOKEN_LAUNCH_TERMS_VERSION;
  if (row.termsVersion !== termsVersion) throw tokenLaunchError("PLAN_EXPIRED");
  if (row.termsAcceptedAt) {
    return { acknowledged: true, termsVersion, acceptedAt: row.termsAcceptedAt.toISOString() };
  }
  const acceptedAt = new Date();
  const updated = await db.transaction(async (tx) => {
    const accepted = await transitionTokenLaunchInTransaction(tx, {
      id: row.id,
      userId,
      from: ["awaiting_confirmation"],
      to: "awaiting_confirmation",
      reasonCode: "terms_and_disclosures_accepted",
      detail: {
        termsVersion,
        creatorFeesEnabled: row.creatorFeesEnabled,
        feeBeneficiary: row.feeBeneficiary,
        creatorFeeTermsAccepted: row.creatorFeesEnabled ? true : null,
      },
      patch: { termsAcceptedAt: acceptedAt },
    });
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "user",
      eventType: "token_launch.terms_accepted",
      entityType: "token_launch",
      entityId: row.id,
      metadataRedacted: {
        termsVersion,
        acceptedAt: acceptedAt.toISOString(),
        creatorFeesEnabled: row.creatorFeesEnabled,
        feeBeneficiary: row.feeBeneficiary,
        creatorFeeNativeBps: row.beneficiaryNativeBps,
        creatorFeeTokenBps: row.beneficiaryTokenBps,
        beneficiaryRightTransferable: strategySnapshotFor(row).beneficiaryNftStandard,
      },
    });
    return accepted;
  });
  return { acknowledged: true, termsVersion, acceptedAt: (updated.termsAcceptedAt ?? acceptedAt).toISOString() };
}

export async function markTokenLaunchSubmittedInTransaction(
  tx: TokenLaunchTransaction,
  userId: string,
  transactionPlanId: string,
  txHash: Hex,
  nonce?: bigint | number,
): Promise<void> {
  const row = (
    await tx
      .select()
      .from(schema.tokenLaunch)
      .where(and(eq(schema.tokenLaunch.userId, userId), eq(schema.tokenLaunch.transactionPlanId, transactionPlanId)))
      .limit(1)
  )[0];
  if (!row) return;
  if (row.transactionHash?.toLowerCase() === txHash.toLowerCase() && ["submitted", "confirmed", "finalized"].includes(row.status)) return;
  await transitionTokenLaunchInTransaction(tx, {
    id: row.id,
    userId,
    from: ["awaiting_confirmation", "reorged"],
    to: "submitted",
    reasonCode: "wallet_transaction_verified",
    patch: { transactionHash: txHash.toLowerCase(), transactionNonce: nonce === undefined ? null : BigInt(nonce), submittedAt: new Date() },
  });
}

/** Fail-closed domain revalidation immediately before the existing wallet payload is returned. */
export async function revalidateTokenLaunchBeforeSigning(
  userId: string,
  transactionPlanId: string,
  network: ChainNetwork,
): Promise<void> {
  const env = getEnv();
  if (network.id !== TOKEN_LAUNCH_CHAIN_ID) throw tokenLaunchError("WALLET_CHAIN_MISMATCH");
  const [launch, intent] = await Promise.all([
    db
      .select()
      .from(schema.tokenLaunch)
      .where(and(eq(schema.tokenLaunch.userId, userId), eq(schema.tokenLaunch.transactionPlanId, transactionPlanId)))
      .limit(1)
      .then((rows) => rows[0]),
    db
      .select()
      .from(schema.chainActionIntent)
      .where(and(eq(schema.chainActionIntent.userId, userId), eq(schema.chainActionIntent.id, transactionPlanId)))
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  if (!launch || !intent) throw new NotFound("Token launch plan was not found");
  const snapshot = strategySnapshotFor(launch);
  if (
    !isAddressEqual(getAddress(launch.strategyAddress), snapshot.strategy) ||
    !isAddressEqual(getAddress(launch.feeSplitterAddress), snapshot.feeSplitter) ||
    !isAddressEqual(getAddress(launch.beneficiaryVaultAddress), snapshot.beneficiaryVault) ||
    launch.creatorFeesEnabled !== snapshot.beneficiaryVaultEnabled ||
    (snapshot.beneficiaryVaultEnabled && !launch.feeBeneficiary) ||
    (!snapshot.beneficiaryVaultEnabled && launch.feeBeneficiary !== null)
  ) {
    throw tokenLaunchError("PLAN_MUTATED");
  }
  if (launch.status !== "awaiting_confirmation") throw tokenLaunchError(launch.status === "expired" ? "PLAN_EXPIRED" : "PLAN_MUTATED");
  if (!launch.termsAcceptedAt || launch.termsVersion !== env.TOKEN_LAUNCH_TERMS_VERSION) {
    throw tokenLaunchError("TERMS_ACKNOWLEDGEMENT_REQUIRED");
  }
  if (intent.approvalExpiresAt && intent.approvalExpiresAt <= new Date()) {
    await transitionTokenLaunch({ id: launch.id, userId, from: ["awaiting_confirmation"], to: "expired", reasonCode: "plan_expired" });
    throw tokenLaunchError("PLAN_EXPIRED");
  }
  if (launch.deploymentFingerprint !== deploymentFingerprint(snapshot)) throw tokenLaunchError("SDK_REGISTRY_MISMATCH");
  const external = await resolveExternalWalletExecutionAccount(userId, TOKEN_LAUNCH_CHAIN_ID);
  if (!external || external.id !== intent.executionAccountId || getAddress(external.address) !== getAddress(launch.walletAddress)) {
    throw tokenLaunchError("WALLET_ACCOUNT_MISMATCH");
  }
  const client = getRobinhoodChainClients().public;
  try {
    await attestTokenLaunchDeployment(client, { force: true, cacheMs: env.TOKEN_LAUNCH_ATTESTATION_CACHE_SECONDS * 1_000 });
    const liveSnapshot = await attestCompatibleInstantLaunchStrategy(client, snapshot.strategy);
    if (deploymentFingerprint(liveSnapshot) !== launch.deploymentFingerprint) {
      throw new Error("Selected strategy changed");
    }
  } catch {
    throw tokenLaunchError("DEPLOYMENT_ATTESTATION_FAILED");
  }
  const simulationAge = launch.simulationCheckedAt ? Date.now() - launch.simulationCheckedAt.getTime() : Number.POSITIVE_INFINITY;
  const currentBlock = await client.getBlockNumber({ cacheTime: 0 }).catch(() => null);
  const simulationBlocksOld =
    currentBlock !== null && launch.simulationBlockNumber !== null
      ? currentBlock - launch.simulationBlockNumber
      : env.TOKEN_LAUNCH_SIMULATION_MAX_BLOCKS + 1;
  const simulationStale =
    simulationAge > env.TOKEN_LAUNCH_SIMULATION_MAX_AGE_SECONDS * 1_000 ||
    simulationBlocksOld > BigInt(env.TOKEN_LAUNCH_SIMULATION_MAX_BLOCKS);
  const canonical = tokenLaunchCanonicalRequestSchema.parse({
    workspaceId: userId,
    userId,
    clientRequestId: launch.clientRequestId,
    chainId: TOKEN_LAUNCH_CHAIN_ID,
    wallet: getAddress(launch.walletAddress),
    name: launch.tokenName,
    symbol: launch.tokenSymbol,
    description: launch.description,
    website: launch.website,
    image: launch.imageUri,
    creatorFeesEnabled: snapshot.beneficiaryVaultEnabled,
    ...(launch.feeBeneficiary ? { feeBeneficiary: getAddress(launch.feeBeneficiary) } : {}),
    strategyAddress: snapshot.strategy,
    userSalt: launch.salt,
    metadataExtraData: launch.metadataExtraData,
  });
  let build;
  let verified;
  try {
    build = await buildTokenLaunch(client, canonical, launch.salt as Hex, snapshot);
    verified = verifyTokenLaunchCalldata({ request: canonical, build, salt: launch.salt as Hex, metadata: metadataFor(canonical) });
  } catch (error) {
    throw preparationError(error);
  }
  const plan = planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
  if (
    plan.type !== "transaction" ||
    getAddress(plan.from) !== canonical.wallet ||
    getAddress(plan.to) !== build.to ||
    plan.value !== 0n ||
    plan.data.toLowerCase() !== build.data.toLowerCase() ||
    launch.semanticPlanHash !== verified.semanticDigest
  ) {
    throw tokenLaunchError("PLAN_MUTATED");
  }
  let worstCaseNativeCost = launch.worstCaseNativeCost;
  if (simulationStale) {
    const fresh = await simulateExecutionPlan(network, plan, canonical.wallet, {
      transactionAbi: ARCHER_LIQUIDITY_LAUNCHER_ABI,
    });
    if (!fresh.success) throw tokenLaunchError("SIMULATION_REVERTED");
    if (!fresh.gasEstimate || !fresh.gasLimit || !fresh.feeData?.maxFeePerGas) {
      throw tokenLaunchError("GAS_ESTIMATION_FAILED");
    }
    const gasUnits = BigInt(fresh.gasEstimate);
    const feeCeiling = BigInt(fresh.gasLimit) * BigInt(fresh.feeData.maxFeePerGas);
    const estimatedCost = fresh.estimatedCostWei ? BigInt(fresh.estimatedCostWei) : feeCeiling;
    worstCaseNativeCost = (estimatedCost > feeCeiling ? estimatedCost : feeCeiling).toString();
    await db.transaction(async (tx) => {
      await tx
        .update(schema.chainActionIntent)
        .set({ simulationEvidence: fresh, simulationPayload: fresh, updatedAt: new Date() })
        .where(eq(schema.chainActionIntent.id, intent.id));
      await tx
        .update(schema.tokenLaunch)
        .set({
          simulationBlockNumber: fresh.blockNumber ? BigInt(fresh.blockNumber) : null,
          simulationBlockHash: fresh.blockHash ?? null,
          simulationCheckedAt: new Date(fresh.simulatedAt),
          gasEstimatedUnits: gasUnits.toString(),
          worstCaseNativeCost,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.tokenLaunch.id, launch.id), eq(schema.tokenLaunch.stateVersion, launch.stateVersion)));
    });
  }
  if (!worstCaseNativeCost) throw tokenLaunchError("GAS_ESTIMATION_FAILED");
  const balance = await client.getBalance({ address: canonical.wallet }).catch(() => null);
  if (balance === null) throw tokenLaunchError("RPC_UNAVAILABLE");
  const requiredBalance = BigInt(worstCaseNativeCost) + BigInt(env.TOKEN_LAUNCH_GAS_BALANCE_RESERVE_WEI);
  if (balance < requiredBalance) throw tokenLaunchError("INSUFFICIENT_GAS_BALANCE");
}

export async function expireTokenLaunchDrafts(now = new Date()): Promise<number> {
  const candidates = await db
    .select({ id: schema.tokenLaunch.id, userId: schema.tokenLaunch.userId })
    .from(schema.tokenLaunch)
    .innerJoin(schema.chainActionIntent, eq(schema.chainActionIntent.id, schema.tokenLaunch.transactionPlanId))
    .where(and(eq(schema.tokenLaunch.status, "awaiting_confirmation"), lt(schema.chainActionIntent.approvalExpiresAt, now)))
    .limit(500);
  let expired = 0;
  for (const candidate of candidates) {
    await transitionTokenLaunch({ id: candidate.id, userId: candidate.userId, from: ["awaiting_confirmation"], to: "expired", reasonCode: "plan_expired" });
    expired += 1;
  }
  return expired;
}

export function tokenLaunchFailureCode(error: unknown): TokenLaunchErrorCode | undefined {
  return error instanceof TokenLaunchError ? error.code as TokenLaunchErrorCode : undefined;
}
