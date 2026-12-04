import { getEnv } from "@robinhood-agent/config";
import {
  buildDynamicCapabilityReport,
  getCachedPreflight,
  robinhoodChainNetwork,
  runProviderPreflight,
} from "@robinhood-agent/robinhood-chain";
import { persistProviderPreflight } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/chain/capabilities — truthful, dynamic capability model (§31, §51).
 * The report is computed from operator configuration + provider preflight
 * health. Client-supplied wallet facts (via `wallet` query) are accepted ONLY
 * as display hints (`reportedByWalletClient`) and are separated from the
 * application's verified execution capability, which is computed server-side.
 */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const network = robinhoodChainNetwork();
    const env = getEnv();
    let cached = getCachedPreflight();
    if (!cached) {
      // First status read in a while: run the provider preflight (read-only,
      // no financial writes) and persist the results for the operator/status UI.
      cached = await runProviderPreflight();
      await persistProviderPreflight(cached).catch(() => undefined);
    }
    const health: Record<string, "ok" | "degraded" | "unavailable" | "unconfigured"> = {};
    for (const check of cached?.checks ?? []) {
      health[check.provider] = check.ok ? "ok" : "unavailable";
    }
    const walletParam = new URL(request.url).searchParams.get("wallet");
    let reportedByWalletClient: { eip5792: boolean; smartAccount: boolean } | undefined;
    if (walletParam) {
      try {
        const parsed = JSON.parse(walletParam) as { eip5792?: boolean; smartAccount?: boolean };
        reportedByWalletClient = {
          eip5792: parsed.eip5792 === true,
          smartAccount: parsed.smartAccount === true,
        };
      } catch {
        // ignore malformed wallet facts
      }
    }
    const report = await buildDynamicCapabilityReport(network.id, {
      operator: {
        alchemyApiKey: Boolean(env.ALCHEMY_API_KEY),
        alchemyGasPolicy: Boolean(env.ALCHEMY_GAS_POLICY_ID),
        uniswapApiKey: Boolean(env.UNISWAP_API_KEY),
        blockscout: true, // free public data source; availability is preflight-driven
        lighter: Boolean(env.LIGHTER_API_URL),
        arcusRead: Boolean(env.ARCUS_API_URL),
      },
      health,
      ...(reportedByWalletClient ? { wallet: reportedByWalletClient } : {}),
    });
    return Response.json(
      {
        ...report,
        reportedByWalletClient,
        verifiedApplicationCapability: {
          // Implementation capability always dominates configuration: EIP-5792
          // batch execution and Arcus orders are not implemented end-to-end.
          walletBatchExecution: false,
          arcusOrderExecution: false,
        },
        preflight: cached ?? null,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
