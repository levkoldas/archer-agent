import { getEnv } from "@robinhood-agent/config";
import { externalReadCache, fingerprint, jsonCodec, policy } from "@robinhood-agent/cache";
import { analysisCapabilitySchema, type AnalysisCapability } from "@robinhood-agent/shared";
import { GoPlusClient } from "../goplus/client.js";
import { CoinGeckoHistoryClient } from "../coingecko/client.js";
import { loadAnalysisSourceRegistry } from "./source-registry.js";
function defaultCapabilities(): AnalysisCapability[] {
  const env = getEnv();
  const discovery: AnalysisCapability[] = [];
  const defaults: Array<[string, string, boolean, string, AnalysisCapability["authentication"]]> = [
    ["robinhood-rpc", "anchored_contract_state", true, "https://docs.robinhood.com/chain/connecting/", "operator_key"],
    [
      "blockscout",
      "source_holders_transfers",
      Boolean(env.BLOCKSCOUT_API_KEY),
      "https://docs.blockscout.com/robinhood-api",
      "operator_key",
    ],
    [
      "rhj",
      "official_stock_identity_reference_actions",
      true,
      "https://docs.robinhood.com/chain/stock-token-apis/",
      "none",
    ],
    ["dexscreener", "observed_markets_promotions", true, "https://docs.dexscreener.com/api/reference", "none"],
    [
      "goplus",
      "token_security",
      true,
      "https://docs.gopluslabs.io/reference/tokensecurityusingget_1",
      env.GOPLUS_API_TOKEN ? "operator_token" : "none",
    ],
    [
      "coingecko",
      "trade_ohlcv",
      Boolean(env.COINGECKO_PRO_API_KEY),
      "https://docs.coingecko.com/reference/pool-ohlcv-contract-address",
      "operator_key",
    ],
    ["morpho", "bound_lending_markets", true, "https://docs.morpho.org/tools/offchain/api/", "none"],
    [
      "lighter",
      "reviewed_derivatives_market",
      Boolean(env.LIGHTER_API_URL),
      "https://apidocs.lighter.xyz/reference/orderbookdetails",
      "none",
    ],
    [
      "github",
      "reviewed_public_repository_activity",
      true,
      "https://docs.github.com/en/rest",
      env.GITHUB_PUBLIC_READ_TOKEN ? "operator_token" : "none",
    ],
    ["reviewed-sources", "documents_feeds_and_context", true, "https://www.rssboard.org/rss-specification", "none"],
  ];
  return defaults.map(([provider, feature, configured, documentationUrl, authentication]) => {
    const observed = discovery.find((d) => d.provider === provider);
    if (observed && configured)
      return {
        ...observed,
        status: observed.expiresAt && Date.parse(observed.expiresAt) < Date.now() ? "unknown" : observed.status,
      };
    return {
      provider,
      feature,
      chainId: 4663,
      adapterVersion: "1",
      status: configured ? "unknown" : "misconfigured",
      documentationUrl,
      checkedAt: null,
      expiresAt: null,
      authentication,
      historyStart: null,
      limitations: configured
        ? [
            "Coverage is established by each report's actual collection; credentials do not imply token or history support",
          ]
        : ["Operator configuration is required for this source"],
    };
  });
}
export async function tokenAnalysisCapabilities(): Promise<AnalysisCapability[]> {
  return discoverTokenAnalysisCapabilities();
}
export async function discoverTokenAnalysisCapabilities() {
  const env = getEnv();
  const registry = await loadAnalysisSourceRegistry();
  const result = await externalReadCache.read({
    identity: {
      environment: env.NODE_ENV,
      provider: "analysis-capabilities",
      operation: "discovery",
      configuration: fingerprint([
        registry,
        env.GOPLUS_API_TOKEN,
        env.COINGECKO_PRO_API_KEY,
        env.GITHUB_PUBLIC_READ_TOKEN,
        env.BLOCKSCOUT_API_KEY,
        env.ROBINHOOD_CHAIN_RPC_URL,
        env.LIGHTER_API_URL,
      ]),
      decoderVersion: "2",
      scope: "public",
      revision: "0",
      arguments: {},
    },
    policy: policy("analysis.capabilities", 3_600_000),
    codec: jsonCodec(analysisCapabilitySchema.array()),
    loader: async (signal) => {
      const records = defaultCapabilities();
      const results = await Promise.allSettled([
        new GoPlusClient().capabilities(signal),
        registry.coingeckoNetwork ? new CoinGeckoHistoryClient().networks(signal) : Promise.resolve(null),
      ]);
      for (let i = 0; i < results.length; i++) {
        const result = results[i]!,
          provider = i === 0 ? "goplus" : "coingecko",
          record = records.find((r) => r.provider === provider)!;
        if (result.status === "rejected" || !result.value) {
          record.status = "unknown";
          continue;
        }
        record.checkedAt = result.value.evidence.observedAt;
        record.expiresAt = new Date(Date.parse(record.checkedAt) + 3600000).toISOString();
        if (i === 0 && "result" in result.value.value)
          record.status = result.value.value.result.some((r) => String(r.id) === "4663") ? "supported" : "unsupported";
        if (i === 1 && "data" in result.value.value)
          record.status = result.value.value.data.some((r) => r.id === registry.coingeckoNetwork?.id)
            ? "supported"
            : "unsupported";
      }
      const checked = records.flatMap((record) => (record.checkedAt ? [Date.parse(record.checkedAt)] : []));
      return {
        payload: records,
        persist: results.every((value) => value.status === "fulfilled" && value.value !== null),
        ...(checked.length ? { originObservedAt: new Date(Math.min(...checked)).toISOString() } : {}),
      };
    },
  });
  return result.observation.payload;
}
