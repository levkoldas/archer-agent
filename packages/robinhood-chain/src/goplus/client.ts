import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { analysisHttp, AnalysisProviderError } from "../token-analysis/http.js";
const flag = z.string().nullable().optional();
export const goPlusTokenSchema = z
  .object({
    is_open_source: flag,
    is_proxy: flag,
    is_mintable: flag,
    can_take_back_ownership: flag,
    owner_change_balance: flag,
    hidden_owner: flag,
    selfdestruct: flag,
    external_call: flag,
    buy_tax: flag,
    sell_tax: flag,
    transfer_tax: flag,
    cannot_buy: flag,
    cannot_sell_all: flag,
    is_honeypot: flag,
    transfer_pausable: flag,
    is_blacklisted: flag,
    is_whitelisted: flag,
    is_anti_whale: flag,
    anti_whale_modifiable: flag,
    trading_cooldown: flag,
    slippage_modifiable: flag,
    personal_slippage_modifiable: flag,
    owner_address: flag,
    creator_address: flag,
    holder_count: flag,
    lp_holder_count: flag,
    total_supply: flag,
    token_name: flag,
    token_symbol: flag,
    is_true_token: flag,
    trust_list: flag,
    honeypot_with_same_creator: flag,
    holders: z
      .array(
        z.object({
          address: z.string(),
          balance: flag,
          percent: flag,
          is_contract: z.union([z.number(), z.string()]).optional(),
          is_locked: z.union([z.number(), z.string()]).optional(),
          tag: flag,
        }),
      )
      .max(1000)
      .optional(),
    dex: z
      .array(z.object({ name: flag, pair: flag, liquidity: flag }))
      .max(100)
      .optional(),
  })
  .passthrough();
export const goPlusFlagMap = {
  is_mintable: "security.permissions.mintable",
  can_take_back_ownership: "security.permissions.reclaimOwnership",
  owner_change_balance: "security.permissions.balanceMutable",
  hidden_owner: "security.permissions.hiddenOwner",
  transfer_pausable: "security.permissions.pause",
  is_blacklisted: "security.permissions.blocklist",
  is_whitelisted: "security.permissions.allowlist",
  trading_cooldown: "security.restrictions.cooldown",
  slippage_modifiable: "security.fees.taxMutable",
  cannot_buy: "security.sellability.cannotBuy",
  cannot_sell_all: "security.sellability.cannotSellAll",
  is_honeypot: "security.sellability.honeypot",
  external_call: "security.codeSignals.externalCalls",
} as const;
const responseSchema = z.object({
  code: z.literal(1),
  message: z.string().optional(),
  result: z.record(z.string(), goPlusTokenSchema),
});
const chainsSchema = z.object({
  code: z.literal(1),
  result: z.array(z.object({ id: z.union([z.string(), z.number()]), name: z.string().optional() })),
});
export class GoPlusClient {
  private request<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, cacheSeconds: number) {
    const env = getEnv();
    return analysisHttp({
      provider: "goplus",
      url: new URL(`https://api.gopluslabs.io/api/v1/${path}`),
      schema,
      signal,
      rate: env.GOPLUS_MAX_RPS,
      headers: env.GOPLUS_API_TOKEN ? { Authorization: `Bearer ${env.GOPLUS_API_TOKEN}` } : {},
      cacheSeconds,
      sourceKind: "security_provider",
    });
  }
  async capabilities(signal: AbortSignal) {
    const result = await this.request("supported_chains?function=token_security", chainsSchema, signal, 3600);
    if (result.value.code !== 1) throw new AnalysisProviderError("provider_error", "goplus");
    return result;
  }
  async security(address: string, signal: AbortSignal) {
    const chains = await this.capabilities(signal);
    if (!chains.value.result.some((c) => String(c.id) === "4663"))
      throw new AnalysisProviderError("unsupported_chain", "goplus");
    const result = await this.request(`token_security/4663?contract_addresses=${address}`, responseSchema.refine(value => value.result[address.toLowerCase()] !== undefined, "Requested GoPlus token missing"), signal, 300);
    if (result.value.code !== 1) throw new AnalysisProviderError("provider_error", "goplus");
    const target = result.value.result[address.toLowerCase()];
    if (!target) throw new AnalysisProviderError("not_indexed", "goplus");
    return { value: target, evidence: result.evidence, capabilities: chains.evidence };
  }
}
