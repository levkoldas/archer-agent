import {
  getStockTokenReferenceAndDexMarketByAddress,
  resolveStockTokenTradeCapability,
} from "@robinhood-agent/chain-service";
import { listActiveRhjStockTokens } from "@robinhood-agent/db";
import { buildDexScreenerEmbedUrl, buildDexScreenerPairUrl } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { resolveTerminalAsset, resolveTerminalContext } from "@/lib/terminal-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MARKETS_CACHE_CONTROL = "private, no-store";

/**
 * GET /api/terminal/markets/:assetUid — Terminal market context (§65):
 * canonical identity, RHJ reference, multiplier, DEX selected-pair state,
 * market health and side-specific capability. RHJ and DEX metrics are read
 * from Archer's worker-maintained cache/database; opening the page never
 * creates a provider REST request. The execution pair remains canonical
 * Stock Token/USDG while the historical chart may use a materially healthier
 * Stock-Token-as-base pair discovered by the same worker. Every DEX Screener
 * URL is derived server-side from persisted provider pair ids and a compile-
 * time provider origin.
 */
export async function GET(request: Request, { params }: { params: Promise<{ assetUid: string }> }) {
  try {
    const context = await resolveTerminalContext(request);
    const { assetUid } = await params;
    const asset = await resolveTerminalAsset(context, { assetUid });

    const [market, capability, active] = await Promise.all([
      getStockTokenReferenceAndDexMarketByAddress(4663, asset.tokenAddress).catch(() => null),
      resolveStockTokenTradeCapability(context.userId),
      listActiveRhjStockTokens(4663).catch(() => []),
    ]);

    const reference = market?.reference ?? null;
    const dex = market?.dexMarket ?? null;
    const dexChart = market?.dexChartMarket ?? null;

    const health = {
      asset: asset.status === "active" ? ("active" as const) : ("inactive" as const),
      rhj: reference
        ? reference.health === "healthy"
          ? ("healthy" as const)
          : reference.health === "stale"
            ? ("stale" as const)
            : reference.health === "halted"
              ? ("halted" as const)
              : ("unavailable" as const)
        : ("unavailable" as const),
      dex: dex
        ? dex.status === "active"
          ? ("healthy" as const)
          : dex.status === "stale"
            ? ("stale" as const)
            : dex.status === "no_pair"
              ? ("direct_pair_unavailable" as const)
              : ("unavailable" as const)
        : ("unavailable" as const),
      // No feature gates: execution providers are always enabled, so the
      // default posture is "available" until a firm quote proves otherwise.
      execution: "available" as const,
    };

    const activeRow = active.find((token) => token.uid?.toLowerCase() === asset.uid.toLowerCase()) ?? null;

    return Response.json(
      {
        asset: {
          uid: asset.uid,
          symbol: asset.symbol,
          name: asset.name,
          tokenAddress: asset.tokenAddress,
          status: asset.status,
          logoUrl: activeRow?.logoUrl ?? null,
          currentMultiplier: asset.currentMultiplier,
          pendingMultiplier: asset.pendingMultiplier,
          tradingCapabilities: asset.tradingCapabilities,
        },
        wallet: {
          boundAddress: context.walletAddress,
        },
        reference: reference
          ? {
              source: "robinhood_rhj_rest" as const,
              semantics: "derived_rhj_underlying_x_current_multiplier" as const,
              rhjUnderlying: {
                bidUsd: reference.underlyingBidUsd,
                askUsd: reference.underlyingAskUsd,
                generatedAt: reference.sourceGeneratedAt,
              },
              rhjTokenReference: {
                buyReferenceUsd: reference.askUsd,
                sellReferenceUsd: reference.bidUsd,
                multiplier: reference.currentMultiplier ?? "1",
                generatedAt: reference.sourceGeneratedAt,
              },
              health: reference.health,
              observedAt: reference.observedAt,
            }
          : null,
        dex: dex
          ? {
              source: "dexscreener" as const,
              semantics: "dex_execution_market_price" as const,
              priceUsdG: dex.priceUsd,
              pairId: dex.pairId,
              dexId: dex.dexId,
              pairUrl: buildDexScreenerPairUrl(dex.pairId),
              embedUrl: buildDexScreenerEmbedUrl(dex.pairId),
              liquidityUsd: dex.liquidityUsd,
              volume24hUsd: dex.volume24hUsd,
              change24hPct: dex.change24hPct,
              status: dex.status,
              observedAt: dex.observedAt,
              chart: dexChart
                ? {
                    pairId: dexChart.pairId,
                    dexId: dexChart.dexId,
                    pairUrl: dexChart.pairUrl,
                    embedUrl: dexChart.embedUrl,
                    quoteTokenAddress: dexChart.quoteTokenAddress,
                    quoteSymbol: dexChart.quoteSymbol,
                    priceUsd: dexChart.priceUsd,
                    liquidityUsd: dexChart.liquidityUsd,
                    volume24hUsd: dexChart.volume24hUsd,
                    change24hPct: dexChart.change24hPct,
                    txns24h: dexChart.txns24h,
                    observedAt: dexChart.observedAt,
                    quality: dexChart.quality,
                    isExecutionPair: dexChart.isExecutionPair,
                  }
                : null,
            }
          : null,
        health,
        capability,
      },
      { headers: { "cache-control": MARKETS_CACHE_CONTROL } },
    );
  } catch (error) {
    return apiError(error);
  }
}
