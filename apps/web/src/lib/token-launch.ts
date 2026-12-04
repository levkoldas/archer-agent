import { z } from "zod";
import {
  tokenLaunchPoolKeySchema,
  tokenLaunchStrategyProfileViewSchema,
} from "@robinhood-agent/robinhood-chain/token-launch/schemas";

const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hexSchema = z.string().regex(/^0x[0-9a-fA-F]*$/);

export const tokenLaunchStatusSchema = z.enum([
  "draft",
  "preparing",
  "preparation_blocked",
  "simulation_failed",
  "awaiting_confirmation",
  "rejected_by_user",
  "expired",
  "submitted",
  "submission_failed",
  "confirmed",
  "finalized",
  "reverted",
  "dropped",
  "replaced",
  "receipt_mismatch",
  "reorged",
  "cancelled",
]);

export const tokenLaunchViewSchema = z.object({
  type: z.enum(["token_launch_preview", "token_launch_status"]),
  launchId: z.string().uuid(),
  transactionPlanId: z.string().uuid().nullable(),
  status: tokenLaunchStatusSchema,
  requiresUserConfirmation: z.boolean(),
  chain: z.object({ id: z.literal(4663), name: z.literal("Robinhood Chain"), explorerUrl: z.url() }),
  wallet: addressSchema,
  token: z.object({
    name: z.string(),
    symbol: z.string(),
    totalSupply: z.string(),
    totalSupplyRaw: z.string().regex(/^\d+$/),
    decimals: z.number().int().min(0).max(255),
    predictedAddress: addressSchema.nullable(),
    metadata: z.object({ description: z.string(), website: z.string(), image: z.string(), extraData: hexSchema }),
    classification: z.literal("unverified_community_erc20"),
  }),
  pool: z.object({
    id: hexSchema.nullable(),
    key: tokenLaunchPoolKeySchema.nullable(),
    quoteCurrency: z.literal("native ETH"),
    feeBps: z.number().min(0),
    lpPermanentlyLocked: z.literal(true),
    creatorInitialAllocation: z.literal("0"),
  }),
  creatorFees: z.object({
    enabled: z.boolean(),
    beneficiary: addressSchema.nullable(),
    beneficiaryVault: addressSchema.nullable(),
    beneficiaryTokenId: z.string().regex(/^\d+$/).nullable(),
    currentOwner: addressSchema.nullable(),
    claimableNativeWei: z.string().regex(/^\d+$/).nullable(),
    claimableTokenRaw: z.string().regex(/^\d+$/).nullable(),
    ownershipStatus: z.enum(["not_applicable", "pending_registration", "registered", "read_unavailable"]),
    beneficiaryMode: z.enum(["none", "canonical_transferable_nft", "custom_contract"]),
    nativeFeeShareBps: z.number().int().min(0).max(10_000),
    tokenFeeShareBps: z.number().int().min(0).max(10_000),
    feeSplits: z.array(z.object({
      recipient: addressSchema,
      nativeBps: z.number().int().min(0).max(10_000),
      tokenBps: z.number().int().min(0).max(10_000),
      useCallback: z.boolean(),
    })),
    claimRequiresCurrentNftOwner: z.boolean(),
    feeCollectionPermissionless: z.literal(true),
    termsSummary: z.string(),
  }),
  strategy: z.object({
    label: z.string(),
    address: addressSchema,
    feeSplitter: addressSchema,
    source: z.enum(["canonical", "user_deployed"]),
    initialTick: z.number().int(),
    lpFeePips: z.number().int(),
    tickSpacing: z.number().int(),
  }),
  transactionTarget: z.object({
    label: z.literal("Verified Uniswap LiquidityLauncher"),
    address: addressSchema,
  }),
  gas: z.object({
    estimatedUnits: z.string().nullable(),
    gasLimit: z.string().nullable(),
    gasLimitMarginBps: z.literal(2_000),
    maxFeePerGasWei: z.string().nullable(),
    maxPriorityFeePerGasWei: z.string().nullable(),
    worstCaseNativeCostWei: z.string().nullable(),
    balanceReserveWei: z.string(),
    requiredBalanceWei: z.string().nullable(),
  }),
  transactionHash: hexSchema.nullable(),
  receipt: z.object({ blockNumber: z.string(), blockHash: hexSchema }).nullable(),
  planExpiresAt: z.string().datetime().nullable(),
  lastChecked: z.object({ blockNumber: z.string().nullable(), at: z.string().datetime().nullable() }),
  error: z.object({ code: z.string(), summary: z.string() }).nullable(),
  workspaceAsset: z.object({ added: z.boolean(), isRecent: z.boolean(), isWatchlisted: z.boolean() }),
  warnings: z.array(z.string()),
  createdAt: z.string().datetime(),
  preparedAt: z.string().datetime().nullable(),
  submittedAt: z.string().datetime().nullable(),
  confirmedAt: z.string().datetime().nullable(),
  finalizedAt: z.string().datetime().nullable(),
});

export const tokenLaunchListSchema = z.object({
  items: z.array(tokenLaunchViewSchema),
  nextCursor: z.string().nullable(),
});

export const tokenLaunchStrategyProfileListSchema = z.object({
  profiles: z.array(tokenLaunchStrategyProfileViewSchema),
});

export const tokenLaunchQuoteSchema = z.object({
  amountInWei: z.string(),
  amountOutRaw: z.string(),
  gasEstimate: z.string(),
  quotedAt: z.string().datetime(),
  source: z.literal("uniswap_v4_quoter"),
});

export const tokenMediaUploadSchema = z.object({
  cid: z.string().min(1).max(128),
  uri: z.string().startsWith("ipfs://"),
  displayUrl: z.url().refine((value) => new URL(value).protocol === "https:", "Token media display URL must use HTTPS"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().positive(),
});

export const tokenLaunchHealthSchema = z.object({
  healthy: z.boolean(),
  reason: z.string().optional(),
  checkedAt: z.string().datetime().optional(),
  blockNumber: z.string().regex(/^\d+$/).optional(),
  contracts: z.object({
    liquidityLauncher: addressSchema.optional(),
    create2Deployer: addressSchema,
    beneficiaryVault: addressSchema.optional(),
    compoundingClaimRecipient: addressSchema.optional(),
    tokenFactory: addressSchema.optional(),
    canonicalFeesOffStrategy: addressSchema,
    canonicalFeesOnStrategy: addressSchema,
  }).optional(),
});

export type TokenLaunchView = z.infer<typeof tokenLaunchViewSchema>;
export type TokenLaunchStatus = z.infer<typeof tokenLaunchStatusSchema>;
export type TokenLaunchList = z.infer<typeof tokenLaunchListSchema>;
export type TokenLaunchQuote = z.infer<typeof tokenLaunchQuoteSchema>;
export type TokenMediaUpload = z.infer<typeof tokenMediaUploadSchema>;
export type TokenLaunchStrategyProfileView = z.infer<typeof tokenLaunchStrategyProfileViewSchema>;

export const ACTIVE_TOKEN_LAUNCH_STATUSES = new Set<TokenLaunchStatus>([
  "draft",
  "preparing",
  "awaiting_confirmation",
  "submitted",
  "confirmed",
  "reorged",
]);

export function parseTokenLaunch(value: unknown): TokenLaunchView {
  return tokenLaunchViewSchema.parse(value);
}

export function parseTokenLaunchList(value: unknown): TokenLaunchList {
  return tokenLaunchListSchema.parse(value);
}

export function shortTokenValue(value: string | null | undefined, head = 8, tail = 6): string {
  if (!value || value.length <= head + tail + 1) return value ?? "—";
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
