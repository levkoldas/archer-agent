"use client";

import dynamic from "next/dynamic";
import { ExternalLink, Landmark, RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { apiErrorMessage, useQueryKeys, useApiQuery } from "@/lib/api";
import { formatUsdCompact, type StockTokenDexChartResponse } from "@/lib/stocks";
import { Button, buttonVariants } from "@/components/ui/button";
import { useQueryScope } from "@/lib/query-scope";
import { cn } from "@/lib/utils";

/**
 * Lightweight Charts local fallback (§30). Rendered only when the DEX
 * Screener iframe cannot load or no embed URL exists; the chart shows the
 * locally sampled selected-pair candles
 * (`sampled_dexscreener_execution_price`), never the RHJ reference series.
 */
const DexLocalFallbackChart = dynamic(
  () => import("@/components/stocks/stock-token-dex-local-chart").then((module) => module.StockTokenDexLocalChart),
  { ssr: false, loading: () => <div className="h-[320px] animate-pulse rounded-xl bg-white/[0.02]" /> },
);

/**
 * Selected Stock Token DEX market history (§27-§30). The primary chart is one
 * DEX Screener embedded iframe for the selected canonical Stock Token/USDG
 * pair; DEX Screener's own controls manage the historical timeframe (the old
 * Archer 1D/1W/1M/3M/1Y/ALL buttons are removed — they had no effect on the
 * provider chart). A Lightweight Charts fallback renders locally accumulated
 * sampled candles when the iframe cannot load.
 *
 * Only the currently selected token mounts an iframe — never one per row.
 *
 * `refetchInterval` defaults to the live `/stocks` behavior (5 minutes).
 * Conversation chart cards pass `false`: historical chat charts fetch current
 * state once and let the provider iframe itself present the live market
 * (§60-§61).
 */
export function StockTokenDexChart({
  symbol,
  tokenAddress,
  chainId,
  researchSecurityId,
  refetchInterval = 300_000,
}: {
  symbol: string;
  tokenAddress?: string | undefined;
  chainId?: number;
  researchSecurityId?: string;
  refetchInterval?: number | false;
}) {
  const queryKeys = useQueryKeys();
  const scope = useQueryScope();
  const resolution = useApiQuery<{ tokenAddress: string; chainId: number }>(queryKeys.stockIdentity(symbol), `/api/stocks/${encodeURIComponent(symbol)}/identity`, { enabled: !tokenAddress });
  const canonicalAddress = tokenAddress ?? resolution.data?.tokenAddress;
  // Track the embed URL that failed rather than a bare boolean so a changed
  // embed (different selected pair/symbol) can load normally without a
  // state-reset effect (§65).
  const [failedEmbedUrl, setFailedEmbedUrl] = useState<string | null>(null);
  const chartKey = queryKeys.stockChart(canonicalAddress ?? "unresolved", chainId ?? scope.networkChainId);
  const chartPath = researchSecurityId
    ? `/api/equity-research/securities/${encodeURIComponent(researchSecurityId)}/token-chart`
    : `/api/stocks/${encodeURIComponent(symbol)}/chart`;
  const chart = useApiQuery<StockTokenDexChartResponse>(chartKey, `${chartPath}?tokenAddress=${encodeURIComponent(canonicalAddress ?? "")}`, { enabled: Boolean(canonicalAddress), staleTime: 0, refetchInterval });

  const data = chart.data;
  const pairLabel = data?.pair?.dexId ? `${symbol} / USDG · ${data.pair.dexId}` : `${symbol} / USDG`;
  const liquidity = data?.pair?.liquidityUsd ? formatUsdCompact(data.pair.liquidityUsd) : null;
  const embedUrl = data?.embedUrl ?? null;
  const showIframe = embedUrl !== null && failedEmbedUrl !== embedUrl;
  const fallback = data?.localFallback;

  const onIframeError = useCallback(() => setFailedEmbedUrl(embedUrl), [embedUrl]);
  const onRetryEmbed = useCallback(() => {
    setFailedEmbedUrl(null);
    void chart.refetch();
  }, [chart]);

  return (
    <div className="chart-frame">
      <div className="panel-heading">
        <span>{pairLabel}</span>
        {data?.pair?.liquidityUsd !== null && data?.pair?.liquidityUsd !== undefined ? (
          <span className="chart-legend">Liquidity {liquidity}</span>
        ) : null}
      </div>

      <p className="text-muted-foreground border-border/55 mx-1 mb-2 border-b pb-2 text-xs leading-relaxed">
        DEX execution-market history for the selected canonical Stock Token/USDG pool. This is not the Robinhood RHJ
        reference-price series.
      </p>

      {(chart.isError || resolution.isError) && !data ? (
        <div
          className="text-muted-foreground flex h-[220px] flex-col items-center justify-center gap-3 px-6 text-center text-sm"
          role="alert"
        >
          <span>{apiErrorMessage(chart.error ?? resolution.error, "DEX chart data is temporarily unavailable.")}</span>
          <Button size="sm" variant="secondary" onClick={() => { if (!canonicalAddress) void resolution.refetch(); else void chart.refetch(); }}>
            <RefreshCw className="size-3.5" /> Retry
          </Button>
        </div>
      ) : chart.isPending && !data ? (
        <div className="h-[420px] animate-pulse rounded-xl bg-white/[0.02] md:h-[520px] lg:h-[600px]" />
      ) : data?.status === "no_pair" ? (
        <div className="text-muted-foreground flex h-[220px] flex-col items-center justify-center gap-2 px-6 text-center text-sm">
          <Landmark className="size-5 opacity-60" />
          <span>No canonical Stock Token/USDG market is currently indexed by DEX Screener.</span>
        </div>
      ) : showIframe ? (
        <div className="relative">
          <iframe
            key={embedUrl}
            src={embedUrl}
            title={`${symbol} DEX market chart`}
            loading="lazy"
            allowFullScreen
            onError={onIframeError}
            className="h-[420px] w-full rounded-xl border-0 bg-transparent md:h-[520px] lg:h-[600px]"
          />
          <span className="text-muted-foreground absolute bottom-2 right-3 text-[0.65rem]">
            DEX market data and chart: DEX Screener
          </span>
        </div>
      ) : fallback && fallback.candles.length > 0 ? (
        <DexLocalFallbackChart key={data?.pair?.pairId} symbol={symbol} candles={fallback.candles} observedAt={fallback.observedAt} />
      ) : (
        <div className="text-muted-foreground flex h-[220px] flex-col items-center justify-center gap-2 px-6 text-center text-sm">
          <span>Historical DEX data is still accumulating.</span>
          <span className="text-xs">
            Archer samples the selected DEX pair every minute; the embedded DEX Screener chart becomes available once
            the provider embed loads.
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-[0.68rem]">
          Source: DEX Screener
          {data?.pair?.pairId ? (
            <>
              {" "}
              · pair {data.pair.pairId.slice(0, 12)}…{data?.status === "stale" ? " · DEX data delayed" : ""}
            </>
          ) : null}
        </span>
        <span className="flex items-center gap-2">
          {data?.pair?.pairUrl ? (
            <a
              href={data.pair.pairUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-7 gap-1.5 px-2 text-xs")}
            >
              Open on DEX Screener <ExternalLink className="size-3" />
            </a>
          ) : null}
          {embedUrl !== null && failedEmbedUrl === embedUrl ? (
            <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2 text-xs" onClick={onRetryEmbed}>
              <RefreshCw className="size-3" /> Reload embed
            </Button>
          ) : null}
        </span>
      </div>
    </div>
  );
}
