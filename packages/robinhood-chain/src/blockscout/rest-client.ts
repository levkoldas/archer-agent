import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { analysisHttp, AnalysisProviderError } from "../token-analysis/http.js";
const address = z.string().regex(/^0x[\da-fA-F]{40}$/);
const entity = z.object({ hash: address, is_contract: z.boolean().optional(), name: z.string().nullable().optional() });
const cursor = z.record(z.string().max(80), z.union([z.string().max(256), z.number(), z.boolean()])).nullable();
export const explorerTokenSchema = z.object({
  address_hash: address.optional(),
  name: z.string().max(256).nullable().optional(),
  symbol: z.string().max(64).nullable().optional(),
  decimals: z.union([z.string(), z.number()]).nullable().optional(),
  type: z.string().optional(),
  total_supply: z.string().nullable().optional(),
  holders_count: z.union([z.string(), z.number()]).nullable().optional(),
});
export const explorerContractSchema = z.object({
  is_verified: z.boolean().optional(),
  is_fully_verified: z.boolean().optional(),
  name: z.string().nullable().optional(),
  compiler_version: z.string().nullable().optional(),
  license_type: z.string().nullable().optional(),
  abi: z.array(z.record(z.string(), z.unknown())).max(2000).nullable().optional(),
  source_code: z.string().max(1800000).nullable().optional(),
  implementations: z.array(entity).max(64).optional(),
  proxy_type: z.string().nullable().optional(),
}).refine(value => value.is_verified !== undefined || value.is_fully_verified !== undefined || value.abi !== undefined || value.source_code !== undefined, "Missing contract representation");
export const explorerAddressSchema = z.object({
  hash: address,
  is_contract: z.boolean(),
  is_verified: z.boolean().optional(),
  creator_address_hash: address.nullable().optional(),
  creation_transaction_hash: z.string().nullable().optional(),
  creation_status: z.string().nullable().optional(),
});
export const explorerHolderPageSchema = z.object({
  items: z.array(z.object({ address: entity, value: z.string().regex(/^\d+$/) })).max(1000),
  next_page_params: cursor,
});
export const explorerTransferPageSchema = z.object({
  items: z
    .array(
      z.object({
        from: entity,
        to: entity,
        total: z
          .object({ value: z.string().nullable().optional(), decimals: z.string().nullable().optional() })
          .nullable()
          .optional(),
        transaction_hash: z.string(),
        block_hash: z.string().optional(),
        block_number: z.number().int(),
        log_index: z.number().int(),
        timestamp: z.string(),
        token: explorerTokenSchema.optional(),
        type: z.string().optional(),
      }),
    )
    .max(1000),
  next_page_params: cursor,
});
export const explorerTransactionsSchema = z.object({
  items: z
    .array(
      z.object({
        hash: z.string().regex(/^0x[\da-fA-F]{64}$/),
        block_number: z.number().int().nullable(),
        timestamp: z.string().nullable(),
        status: z.string().nullable(),
        result: z.string().max(1024).nullable().optional(),
        fee: z.object({ type: z.string(), value: z.string().regex(/^\d+$/) }).nullable(),
        to: entity.nullable(),
      }),
    )
    .max(1000),
  next_page_params: cursor,
});
export class BlockscoutRestClient {
  async get<T>(
    path: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    next?: Record<string, string | number | boolean> | null,
  ) {
    const env = getEnv();
    if (!env.BLOCKSCOUT_API_KEY) throw new AnalysisProviderError("provider_not_configured", "blockscout");
    const base = env.BLOCKSCOUT_API_KEY.startsWith("proapi_")
      ? `${env.BLOCKSCOUT_PRO_API_URL}/4663/api/v2`
      : `${env.BLOCKSCOUT_API_URL}/api/v2`;
    const url = new URL(`${base}${path}`);
    url.searchParams.set("apikey", env.BLOCKSCOUT_API_KEY);
    for (const [key, value] of Object.entries(next ?? {}))
      if (key !== "apikey" && /^[a-z_]+$/.test(key)) url.searchParams.set(key, String(value));
    return analysisHttp({
      provider: "blockscout",
      url,
      schema,
      signal,
      rate: env.BLOCKSCOUT_MAX_RPS,
      cacheSeconds: 60,
      operationVersion: "blockscout-bound-v2",
      sourceKind: "explorer",
    });
  }
  transactions(address: string, signal: AbortSignal, next?: Record<string, string | number | boolean> | null) {
    return this.get(`/addresses/${address}/transactions`, explorerTransactionsSchema, signal, next);
  }
  token(address: string, signal: AbortSignal) {
    return this.get(`/tokens/${address}`, explorerTokenSchema.refine(value => value.address_hash?.toLowerCase() === address.toLowerCase(), "Explorer token mismatch"), signal);
  }
  contract(address: string, signal: AbortSignal) {
    return this.get(`/smart-contracts/${address}`, explorerContractSchema, signal);
  }
  address(address: string, signal: AbortSignal) {
    return this.get(`/addresses/${address}`, explorerAddressSchema.refine(value => value.hash.toLowerCase() === address.toLowerCase(), "Explorer address mismatch"), signal);
  }
  holders(address: string, signal: AbortSignal, next?: Record<string, string | number | boolean> | null) {
    return this.get(`/tokens/${address}/holders`, explorerHolderPageSchema, signal, next);
  }
  transfers(address: string, signal: AbortSignal, next?: Record<string, string | number | boolean> | null) {
    return this.get(`/tokens/${address}/transfers`, explorerTransferPageSchema.refine(value => value.items.every(item => item.token?.address_hash?.toLowerCase() === address.toLowerCase()), "Explorer transfer token mismatch"), signal, next);
  }
}
