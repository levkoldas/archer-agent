import { getAddress, isAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import {
  TOKEN_LAUNCH_CHAIN_ID,
  TOKEN_LAUNCH_EMPTY_BYTES,
} from "./constants.js";

// Passed through byte-for-byte. The factory accepts arbitrary strings, so the
// application does not normalize, capitalize, reserve, or interpret them.
export const tokenLaunchNameSchema = z.string();
export const tokenLaunchSymbolSchema = z.string();
export const tokenLaunchDescriptionSchema = z.string();

export const tokenLaunchWebsiteSchema = z.string();
export const tokenLaunchImageSchema = z.string();

export const tokenLaunchClientRequestIdSchema = z.string().uuid("Client request id must be a UUID");

export const tokenLaunchFeeBeneficiarySchema = z
  .string()
  .trim()
  .refine(isAddress, "Invalid creator-fee beneficiary address")
  .transform((value) => getAddress(value));

export const tokenLaunchBytes32Schema = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value),
  "Expected a 32-byte hex value",
);

export const tokenLaunchFeeSplitSchema = z
  .object({
    recipient: tokenLaunchFeeBeneficiarySchema,
    nativeBps: z.coerce.number().int().min(0).max(10_000),
    tokenBps: z.coerce.number().int().min(0).max(10_000),
    useCallback: z.boolean().default(false),
  })
  .strict()
  .refine((split) => split.nativeBps !== 0 || split.tokenBps !== 0, {
    message: "A fee recipient must receive at least one side of the fees",
  });

export type TokenLaunchFeeSplit = z.infer<typeof tokenLaunchFeeSplitSchema>;

const tokenLaunchStrategyProfileFields = {
  label: z.string().trim().min(1),
  feeSplits: z.array(tokenLaunchFeeSplitSchema).min(1),
  beneficiaryVault: tokenLaunchFeeBeneficiarySchema,
  initialTick: z.coerce.number().int().min(-8_388_608).max(8_388_607),
  feeSplitterSalt: tokenLaunchBytes32Schema.optional(),
  strategySalt: tokenLaunchBytes32Schema.optional(),
};

const tokenLaunchStrategyProfileBaseSchema = z.object(tokenLaunchStrategyProfileFields).strict();

function validateTokenLaunchStrategyProfile(
  value: z.infer<typeof tokenLaunchStrategyProfileBaseSchema>,
  context: z.RefinementCtx,
) {
    const recipients = value.feeSplits.map((split) => split.recipient.toLowerCase());
    if (new Set(recipients).size !== recipients.length) {
      context.addIssue({ code: "custom", path: ["feeSplits"], message: "Fee recipients must be unique" });
    }
    const nativeTotal = value.feeSplits.reduce((total, split) => total + split.nativeBps, 0);
    const tokenTotal = value.feeSplits.reduce((total, split) => total + split.tokenBps, 0);
    if (nativeTotal !== 10_000) {
      context.addIssue({ code: "custom", path: ["feeSplits"], message: "Native fee shares must total 10,000 bps" });
    }
    if (tokenTotal !== 10_000) {
      context.addIssue({ code: "custom", path: ["feeSplits"], message: "Token fee shares must total 10,000 bps" });
    }
}

export const tokenLaunchStrategyProfileBodySchema = tokenLaunchStrategyProfileBaseSchema
  .superRefine(validateTokenLaunchStrategyProfile);

export const tokenLaunchStrategyProfileInputSchema = z
  .object({
    clientRequestId: tokenLaunchClientRequestIdSchema,
    ...tokenLaunchStrategyProfileFields,
  })
  .strict()
  .superRefine(validateTokenLaunchStrategyProfile);

export type TokenLaunchStrategyProfileInput = z.infer<typeof tokenLaunchStrategyProfileInputSchema>;

export const tokenLaunchStrategyProfileStatusSchema = z.enum([
  "fee_splitter_ready_to_confirm",
  "fee_splitter_pending",
  "ready_for_strategy",
  "strategy_ready_to_confirm",
  "strategy_pending",
  "ready",
  "failed",
]);

export const tokenLaunchStrategyProfileViewSchema = z.object({
  id: z.string().uuid(),
  label: z.string(),
  chainId: z.literal(TOKEN_LAUNCH_CHAIN_ID),
  wallet: tokenLaunchFeeBeneficiarySchema,
  status: tokenLaunchStrategyProfileStatusSchema,
  currentIntentId: z.string().uuid().nullable(),
  feeSplitterIntentId: z.string().uuid().nullable(),
  strategyIntentId: z.string().uuid().nullable(),
  feeSplitter: tokenLaunchFeeBeneficiarySchema,
  strategy: tokenLaunchFeeBeneficiarySchema,
  beneficiaryVault: tokenLaunchFeeBeneficiarySchema,
  initialTick: z.number().int(),
  feeSplitterSalt: tokenLaunchBytes32Schema,
  strategySalt: tokenLaunchBytes32Schema,
  feeSplits: z.array(tokenLaunchFeeSplitSchema),
  sourceCommit: z.string().regex(/^[0-9a-f]{40}$/),
  error: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict();

export type TokenLaunchStrategyProfileView = z.infer<typeof tokenLaunchStrategyProfileViewSchema>;

const uintString = (bits: number) => z.string().regex(/^\d+$/).refine(
  (value) => BigInt(value) < (1n << BigInt(bits)),
  `Value must fit uint${bits}`,
);
const tokenLaunchBytesSchema = z.custom<Hex>(
  (value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value),
  "Expected byte-aligned hex",
);

export const tokenLaunchComposerCallSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("create_token"),
    factory: tokenLaunchFeeBeneficiarySchema,
    name: z.string(),
    symbol: z.string(),
    decimals: z.coerce.number().int().min(0).max(255),
    initialSupplyRaw: uintString(128),
    recipient: tokenLaunchFeeBeneficiarySchema,
    tokenData: tokenLaunchBytesSchema,
  }).strict(),
  z.object({
    kind: z.literal("deposit_token"),
    token: tokenLaunchFeeBeneficiarySchema,
    amountRaw: uintString(160),
  }).strict(),
  z.object({
    kind: z.literal("distribute_token"),
    token: tokenLaunchFeeBeneficiarySchema,
    strategy: tokenLaunchFeeBeneficiarySchema,
    amountRaw: uintString(128),
    configData: tokenLaunchBytesSchema,
    salt: tokenLaunchBytes32Schema,
  }).strict(),
  z.object({
    kind: z.literal("distribute_native"),
    strategy: tokenLaunchFeeBeneficiarySchema,
    configData: tokenLaunchBytesSchema,
    salt: tokenLaunchBytes32Schema,
    nativeAmountWei: uintString(256),
  }).strict(),
  z.object({
    kind: z.literal("raw_call"),
    data: z.custom<Hex>(
      (value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})+$/.test(value),
      "Raw nested call must contain byte-aligned calldata",
    ),
    label: z.string().default("Custom launcher call"),
  }).strict(),
]);

export type TokenLaunchComposerCall = z.infer<typeof tokenLaunchComposerCallSchema>;

export const tokenLaunchComposerInputSchema = z.object({
  clientRequestId: tokenLaunchClientRequestIdSchema,
  launcher: tokenLaunchFeeBeneficiarySchema,
  valueWei: uintString(256),
  calls: z.array(tokenLaunchComposerCallSchema).min(1),
  acknowledgeUnverifiedTargets: z.literal(true),
}).strict();

export type TokenLaunchComposerInput = z.infer<typeof tokenLaunchComposerInputSchema>;

export const tokenLaunchFormSchema = z
  .object({
    clientRequestId: tokenLaunchClientRequestIdSchema,
    name: tokenLaunchNameSchema,
    symbol: tokenLaunchSymbolSchema,
    description: tokenLaunchDescriptionSchema.default(""),
    website: tokenLaunchWebsiteSchema.default(""),
    image: tokenLaunchImageSchema.default(""),
    creatorFeesEnabled: z.boolean().default(false),
    feeBeneficiary: tokenLaunchFeeBeneficiarySchema.optional(),
    strategyAddress: tokenLaunchFeeBeneficiarySchema.optional(),
    userSalt: tokenLaunchBytes32Schema.optional(),
    metadataExtraData: z
      .custom<Hex>((value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value))
      .default(TOKEN_LAUNCH_EMPTY_BYTES),
  })
  .strict();

export type TokenLaunchForm = z.infer<typeof tokenLaunchFormSchema>;

export const tokenLaunchMetadataSchema = z
  .object({
    description: tokenLaunchDescriptionSchema,
    website: tokenLaunchWebsiteSchema,
    image: tokenLaunchImageSchema,
    extraData: z.custom<Hex>(
      (value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value),
      "Metadata extraData must be byte-aligned hex",
    ),
  })
  .strict();

export type TokenLaunchMetadata = z.infer<typeof tokenLaunchMetadataSchema>;

export const tokenLaunchCanonicalRequestSchema = tokenLaunchFormSchema.extend({
    workspaceId: z.string().uuid(),
    userId: z.string().uuid(),
    chainId: z.literal(TOKEN_LAUNCH_CHAIN_ID),
    wallet: z
      .string()
      .refine(isAddress, "Invalid wallet address")
      .transform((value) => getAddress(value)),
  })
  .strict();

export type TokenLaunchCanonicalRequest = z.infer<typeof tokenLaunchCanonicalRequestSchema>;

export const tokenLaunchPreparedTransactionSchema = z
  .object({
    chainId: z.literal(TOKEN_LAUNCH_CHAIN_ID),
    from: z.custom<Address>((value) => typeof value === "string" && isAddress(value)),
    to: z.custom<Address>((value) => typeof value === "string" && isAddress(value)),
    value: z.literal(0n),
    data: z.custom<Hex>((value) => typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})+$/.test(value)),
  })
  .strict();

export type TokenLaunchPreparedTransaction = z.infer<typeof tokenLaunchPreparedTransactionSchema>;

const tokenLaunchAddressSchema = z
  .string()
  .refine(isAddress, "Invalid pool address")
  .transform((value) => getAddress(value));

/** Persisted Uniswap v4 PoolKey emitted by an attested Instant Launch. */
export const tokenLaunchPoolKeySchema = z
  .object({
    currency0: tokenLaunchAddressSchema,
    currency1: tokenLaunchAddressSchema,
    fee: z.number().int().min(0).max(0xff_ffff),
    tickSpacing: z.number().int().min(-0x80_0000).max(0x7f_ffff).refine((value) => value !== 0),
    hooks: tokenLaunchAddressSchema,
  })
  .strict();

export type TokenLaunchPoolKey = z.infer<typeof tokenLaunchPoolKeySchema>;
