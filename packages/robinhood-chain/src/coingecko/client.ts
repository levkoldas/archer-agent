import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { analysisHttp, AnalysisProviderError } from "../token-analysis/http.js";
const networksSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({ name: z.string(), coingecko_asset_platform_id: z.string().nullable() }),
    }),
  ),
});
const ohlcvSchema = z.object({
  data: z.object({
    attributes: z.object({
      ohlcv_list: z
        .array(
          z.tuple([
            z.number().int(),
            z.number().positive(),
            z.number().positive(),
            z.number().positive(),
            z.number().positive(),
            z.number().nonnegative(),
          ]),
        )
        .max(1000),
    }),
  }),
  meta: z.object({ base: z.object({ address: z.string() }), quote: z.object({ address: z.string() }) }),
});
export class CoinGeckoHistoryClient {
  private request<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, cacheSeconds: number) {
    const env = getEnv();
    if (!env.COINGECKO_PRO_API_KEY) throw new AnalysisProviderError("provider_not_configured", "coingecko");
    return analysisHttp({
      provider: "coingecko",
      url: new URL(`https://pro-api.coingecko.com/api/v3/onchain/${path}`),
      schema,
      signal,
      headers: { "x-cg-pro-api-key": env.COINGECKO_PRO_API_KEY },
      rate: env.COINGECKO_MAX_RPS,
      cacheSeconds,
      operationVersion: "coingecko-pool-bound-v3",
      sourceKind: "market_provider",
    });
  }
  networks(signal: AbortSignal) {
    return this.request("networks", networksSchema, signal, 3600);
  }
  async history(network: string, poolId: string, address: string, before: number, signal: AbortSignal) {
    if (!/^[a-z0-9_-]{1,80}$/.test(network) || !/^0x[\da-fA-F]{40}$/.test(poolId))
      throw new AnalysisProviderError("unsupported_market", "coingecko");
    const networks = await this.networks(signal);
    if (!networks.value.data.some((n) => n.id === network))
      throw new AnalysisProviderError("unsupported_chain", "coingecko");
    const relationship = z.object({ data: z.object({ id: z.string() }) });
    const pool = await this.request(`networks/${network}/pools/${poolId}`, z.object({ data: z.object({
      id: z.string(), type: z.literal("pool"), attributes: z.object({ address: z.string() }),
      relationships: z.object({ base_token: relationship, quote_token: relationship }),
    }) }).refine(value => value.data.id.toLowerCase() === `${network}_${poolId}`.toLowerCase() && value.data.attributes.address.toLowerCase() === poolId.toLowerCase() && [value.data.relationships.base_token.data.id, value.data.relationships.quote_token.data.id].some(id => id.toLowerCase() === `${network}_${address}`.toLowerCase()), "CoinGecko pool/network/token binding mismatch"), signal, 60);
    const baseAddress = pool.value.data.relationships.base_token.data.id.slice(network.length + 1).toLowerCase();
    const quoteAddress = pool.value.data.relationships.quote_token.data.id.slice(network.length + 1).toLowerCase();
    const result = await this.request(
      `networks/${network}/pools/${poolId}/ohlcv/day?token=${address}&currency=usd&include_empty_intervals=false&limit=1000&before_timestamp=${before}`,
      ohlcvSchema.refine(value => value.meta.base.address.toLowerCase() === baseAddress && value.meta.quote.address.toLowerCase() === quoteAddress && value.data.attributes.ohlcv_list.every(row => row[0] < before), "CoinGecko token/range binding mismatch"),
      signal,
      60,
    );
    if (
      ![result.value.meta.base.address, result.value.meta.quote.address].some(
        (a) => a.toLowerCase() === address.toLowerCase(),
      )
    )
      throw new AnalysisProviderError("unverified_binding", "coingecko");
    return result;
  }
}
