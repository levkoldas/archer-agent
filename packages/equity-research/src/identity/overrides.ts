import { Decimal } from "decimal.js";
import { z } from "zod";
import {
  equityAdrQuoteBasisSchema,
  equitySecurityTypeSchema,
  equitySharesBasisSchema,
  signedDecimalStringSchema,
} from "@robinhood-agent/shared";
import { normalizeCik, normalizeEvmAddress, normalizeIsin } from "./normalizers.js";

const normalizedCikSchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}$/, "CIK must contain 1–10 digits")
  .transform(normalizeCik);
const normalizedIsinSchema = z.string().transform((value, context) => {
  const isin = normalizeIsin(value);
  if (isin) return isin;
  context.addIssue({ code: "custom", message: "ISIN checksum is invalid" });
  return z.NEVER;
});
const normalizedAddressSchema = z.string().trim().transform((value, context) => {
  const address = normalizeEvmAddress(value);
  if (address) return address;
  context.addIssue({ code: "custom", message: "Token address must be a 20-byte EVM address" });
  return z.NEVER;
});

const identityOverrideSchema = z
  .object({
    rhjAssetId: z.string().trim().min(1).max(300).optional(),
    chainId: z.number().int().positive().optional(),
    tokenAddress: normalizedAddressSchema.optional(),
    securityId: z.string().uuid().optional(),
    decision: z.enum(["resolved", "rejected"]).default("resolved"),
    cik: normalizedCikSchema.optional(),
    isin: normalizedIsinSchema.optional(),
    ticker: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .transform((value) => value.toUpperCase())
      .optional(),
    exchangeMic: z
      .string()
      .trim()
      .min(2)
      .max(16)
      .transform((value) => value.toUpperCase())
      .optional(),
    securityType: equitySecurityTypeSchema,
    adrRatio: signedDecimalStringSchema
      .pipe(z.string().refine((value) => new Decimal(value).gt(0), "ADR ratio must be positive"))
      .optional(),
    adrQuoteBasis: equityAdrQuoteBasisSchema.optional(),
    sharesBasis: equitySharesBasisSchema.optional(),
    reason: z.string().trim().min(1).max(2_000),
    locked: z.literal(true),
  })
  .superRefine((value, context) => {
    if (!value.rhjAssetId && !(value.chainId && value.tokenAddress)) {
      context.addIssue({
        code: "custom",
        path: ["rhjAssetId"],
        message: "Override requires an RHJ asset ID or chain/token deployment",
      });
    }
    if (Boolean(value.chainId) !== Boolean(value.tokenAddress)) {
      context.addIssue({
        code: "custom",
        path: ["tokenAddress"],
        message: "chainId and tokenAddress must be supplied together",
      });
    }
    if (value.decision === "resolved" && !value.securityId && !value.cik && !value.isin && !value.ticker) {
      context.addIssue({
        code: "custom",
        path: ["securityId"],
        message: "Resolved override requires a stable security or issuer identifier",
      });
    }
  });
export type IdentityOverride = z.infer<typeof identityOverrideSchema>;

export class IdentityOverrideRegistry {
  private readonly byAssetId = new Map<string, IdentityOverride>();
  private readonly byDeployment = new Map<string, IdentityOverride>();

  constructor(overrides: readonly IdentityOverride[]) {
    for (const raw of overrides) {
      const override = identityOverrideSchema.parse(raw);
      if (override.rhjAssetId) {
        const key = override.rhjAssetId.toLowerCase();
        if (this.byAssetId.has(key))
          throw new Error(`Duplicate identity override for RHJ asset ${override.rhjAssetId}`);
        this.byAssetId.set(key, override);
      }
      if (override.chainId && override.tokenAddress) {
        const key = `${override.chainId}:${override.tokenAddress}`;
        if (this.byDeployment.has(key)) throw new Error(`Duplicate identity override for token deployment ${key}`);
        this.byDeployment.set(key, override);
      }
    }
  }

  resolve(input: { rhjAssetId: string | null; chainId: number; tokenAddress: string }): IdentityOverride | null {
    if (input.rhjAssetId) {
      const found = this.byAssetId.get(input.rhjAssetId.trim().toLowerCase());
      if (found) return found;
    }
    const address = normalizeEvmAddress(input.tokenAddress.trim());
    return address ? (this.byDeployment.get(`${input.chainId}:${address}`) ?? null) : null;
  }
}
