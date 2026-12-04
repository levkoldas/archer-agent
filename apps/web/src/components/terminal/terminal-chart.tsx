"use client";

import { AlertTriangle, ExternalLink, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { relativeTime } from "@robinhood-agent/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  formatChangePct,
  formatUsdCompact,
  type TerminalMarketResponse,
} from "@/lib/terminal";
import { cn } from "@/lib/utils";
import { TerminalEmptyState } from "./terminal-empty-state";

const EMBED_LOAD_TIMEOUT_MS = 20_000;

/**
 * Terminal DEX chart. DEX Screener owns the interactive historical chart and
 * its timeframe controls. Archer prefers the canonical USDG execution pair,
 * but can use a materially healthier Stock-Token-as-base chart pair when the
 * direct pool is too thin. Pair provenance stays explicit and a thin market
 * is never made to look healthy by fabricating candles. Archer's sampled REST
 * snapshots remain health/analytics data, not exchange-native OHLC.
 */
export function TerminalChart({
  symbol,
  dex,
}: {
  symbol: string;
  dex: TerminalMarketResponse["dex"] | null | undefined;
}) {
  // Track iframe state by URL rather than with reset effects. A canonical pair
  // or chart-pair switch naturally produces a new URL and therefore a fresh
  // iframe state.
  const [loadedEmbedUrl, setLoadedEmbedUrl] = useState<string | null>(null);
  const [failedEmbedUrl, setFailedEmbedUrl] = useState<string | null>(null);
  const [revealedThinEmbedUrl, setRevealedThinEmbedUrl] = useState<string | null>(null);

  const chart = dex?.chart ?? null;
  const embedUrl = chart?.embedUrl ?? dex?.embedUrl ?? null;
  const pairUrl = chart?.pairUrl ?? dex?.pairUrl ?? null;
  const chartQuality = chart?.quality ?? "good";
  const thinChart = chartQuality === "thin";
  const limitedChart = chartQuality === "limited";
  const thinChartRevealed = embedUrl !== null && revealedThinEmbedUrl === embedUrl;
  const showIframe =
    embedUrl !== null && failedEmbedUrl !== embedUrl && (!thinChart || thinChartRevealed);
  const iframeLoaded = embedUrl !== null && loadedEmbedUrl === embedUrl;
  const chartLiquidity = chart?.liquidityUsd ?? dex?.liquidityUsd ?? null;
  const chartVolume = chart?.volume24hUsd ?? dex?.volume24hUsd ?? null;
  const chartChange = chart?.change24hPct ?? dex?.change24hPct ?? null;
  const chartObservedAt = chart?.observedAt ?? dex?.observedAt ?? null;
  const chartTxns24h = chart?.txns24h ?? null;
  const change24h = formatChangePct(chartChange);
  const changeValue = chartChange ? Number.parseFloat(chartChange) : Number.NaN;
  const changeClass = Number.isFinite(changeValue)
    ? changeValue > 0
      ? "text-emerald-400"
      : changeValue < 0
        ? "text-rose-400"
        : "text-muted-foreground"
    : "text-muted-foreground";

  const onIframeLoad = useCallback(() => {
    if (!embedUrl) return;
    setLoadedEmbedUrl(embedUrl);
    setFailedEmbedUrl((failed) => (failed === embedUrl ? null : failed));
  }, [embedUrl]);

  const onIframeError = useCallback(() => {
    if (!embedUrl) return;
    setFailedEmbedUrl(embedUrl);
    setLoadedEmbedUrl((loaded) => (loaded === embedUrl ? null : loaded));
  }, [embedUrl]);

  const onRetryEmbed = useCallback(() => {
    if (!embedUrl) return;
    setFailedEmbedUrl((failed) => (failed === embedUrl ? null : failed));
    setLoadedEmbedUrl((loaded) => (loaded === embedUrl ? null : loaded));
  }, [embedUrl]);

  const onRevealThinChart = useCallback(() => {
    if (!embedUrl) return;
    setRevealedThinEmbedUrl(embedUrl);
  }, [embedUrl]);

  useEffect(() => {
    if (!embedUrl || !showIframe || iframeLoaded || failedEmbedUrl === embedUrl) return;
    const timeout = window.setTimeout(() => {
      setFailedEmbedUrl(embedUrl);
    }, EMBED_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [embedUrl, failedEmbedUrl, iframeLoaded, showIframe]);

  const noPair = dex?.status === "no_pair";
  const initializing = dex?.status === "initializing";
  const chartUnavailable = !dex || !embedUrl;
  const chartUsesExecutionPair = chart?.isExecutionPair ?? true;
  const chartDexId = chart?.dexId ?? dex?.dexId ?? null;
  const chartQuoteSymbol = chart?.quoteSymbol ?? "USDG";
  const subtitle = chartUsesExecutionPair
    ? `${symbol} / ${chartQuoteSymbol} · interactive chart provided by DEX Screener`
    : noPair
      ? `${symbol} / ${chartQuoteSymbol} · most active indexed DEX market · no direct USDG pair is currently selected`
      : `${symbol} / ${chartQuoteSymbol} · most active indexed DEX market for chart history · execution remains ${symbol} / USDG`;

  return (
    <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/55 bg-card/45">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border/50 px-3 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">Stock Token DEX market</h3>
            {chartDexId ? (
              <span className="rounded-md border border-border/55 bg-secondary/45 px-1.5 py-0.5 text-[0.62rem] font-medium text-muted-foreground">
                {chartDexId}
              </span>
            ) : null}
            {!chartUsesExecutionPair ? (
              <span className="rounded-md border border-sky-400/20 bg-sky-400/10 px-1.5 py-0.5 text-[0.62rem] font-medium text-sky-300">
                chart pair
              </span>
            ) : null}
            {limitedChart ? (
              <span className="rounded-md border border-amber-400/20 bg-amber-400/10 px-1.5 py-0.5 text-[0.62rem] font-medium text-amber-300">
                limited activity
              </span>
            ) : null}
            {thinChart ? (
              <span className="rounded-md border border-amber-400/20 bg-amber-400/10 px-1.5 py-0.5 text-[0.62rem] font-medium text-amber-300">
                thin market
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-[0.68rem] text-muted-foreground">{subtitle}</p>
        </div>

        <dl className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-[0.66rem]">
          <div className="flex items-baseline gap-1.5">
            <dt className="text-muted-foreground">Liquidity</dt>
            <dd className="font-mono font-medium tabular-nums">{formatUsdCompact(chartLiquidity)}</dd>
          </div>
          <div className="flex items-baseline gap-1.5">
            <dt className="text-muted-foreground">24h volume</dt>
            <dd className="font-mono font-medium tabular-nums">{formatUsdCompact(chartVolume)}</dd>
          </div>
          {chartTxns24h !== null ? (
            <div className="flex items-baseline gap-1.5">
              <dt className="text-muted-foreground">24h trades</dt>
              <dd className="font-mono font-medium tabular-nums">{chartTxns24h.toLocaleString("en-US")}</dd>
            </div>
          ) : null}
          <div className="flex items-baseline gap-1.5">
            <dt className="text-muted-foreground">24h</dt>
            <dd className={cn("font-mono font-medium tabular-nums", changeClass)}>{change24h ?? "—"}</dd>
          </div>
        </dl>
      </header>

      {initializing ? (
        <TerminalEmptyState
          title="DEX market discovery is initializing"
          detail="Archer is resolving the canonical Stock Token/USDG market from DEX Screener metadata."
        />
      ) : noPair && !embedUrl ? (
        <TerminalEmptyState
          title="No canonical DEX market is available"
          detail="DEX Screener has not indexed a canonical Stock Token/USDG pair for this asset yet."
        />
      ) : chartUnavailable ? (
        <TerminalEmptyState
          title="DEX market data is temporarily unavailable"
          detail="The selected market cannot currently be resolved to a DEX Screener chart."
        />
      ) : thinChart && !thinChartRevealed ? (
        <div className="flex min-h-[360px] flex-col items-center justify-center gap-4 px-6 text-center">
          <span className="flex size-10 items-center justify-center rounded-full bg-amber-400/10 text-amber-300">
            <AlertTriangle className="size-5" aria-hidden />
          </span>
          <div className="max-w-lg">
            <p className="text-sm font-medium">This DEX market is too thin for a useful default chart</p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              The provider pair currently has {formatUsdCompact(chartLiquidity)} liquidity, {formatUsdCompact(chartVolume)} 24h volume
              {chartTxns24h !== null
                ? `, and ${chartTxns24h.toLocaleString("en-US")} trades in the last 24 hours`
                : ""}
              . DEX Screener can legitimately render a flat or indefinitely loading chart for markets this sparse; Archer
              does not fabricate candles to make it look active.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" variant="secondary" onClick={onRevealThinChart}>
              Show DEX chart anyway
            </Button>
            {pairUrl ? (
              <a
                href={pairUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1.5")}
              >
                Open DEX Screener <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </div>
        </div>
      ) : showIframe ? (
        <div className="relative min-h-[420px] bg-black">
          {limitedChart ? (
            <div className="border-b border-amber-400/15 bg-amber-400/[0.06] px-3 py-1.5 text-[0.65rem] text-amber-200/85">
              Limited recent DEX activity — sparse candles and long flat periods may reflect the underlying market rather
              than a rendering problem.
            </div>
          ) : null}
          {!iframeLoaded ? (
            <div
              className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/85"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="size-3.5 animate-spin rounded-full border border-current border-r-transparent" />
                Loading DEX Screener chart…
              </div>
            </div>
          ) : null}
          <iframe
            key={embedUrl}
            src={embedUrl}
            title={`${symbol} DEX Screener market chart`}
            loading="eager"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            onLoad={onIframeLoad}
            onError={onIframeError}
            className="block h-[420px] w-full border-0 bg-black sm:h-[460px] xl:h-[500px]"
          />
        </div>
      ) : (
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 px-6 text-center">
          <div>
            <p className="text-sm font-medium">DEX Screener chart could not be embedded</p>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
              The market metadata is still available. Reload the provider chart or open this pair directly on DEX
              Screener.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" variant="secondary" onClick={onRetryEmbed}>
              <RefreshCw className="size-3.5" /> Reload chart
            </Button>
            {pairUrl ? (
              <a
                href={pairUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1.5")}
              >
                Open DEX Screener <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </div>
        </div>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-1.5">
        <span className="min-w-0 truncate text-[0.65rem] text-muted-foreground">
          Metadata: DEX Screener API
          {chart?.pairId ? ` · chart pair ${chart.pairId.slice(0, 12)}…` : dex?.pairId ? ` · pair ${dex.pairId.slice(0, 12)}…` : ""}
          {!chartUsesExecutionPair && dex?.pairId ? ` · USDG execution pair ${dex.pairId.slice(0, 10)}…` : ""}
          {chartObservedAt ? ` · updated ${relativeTime(chartObservedAt)}` : ""}
          {dex?.status === "stale"
            ? " · metadata delayed"
            : dex?.status === "no_pair"
              ? " · direct USDG pair unavailable"
            : dex?.status === "unavailable"
              ? " · metadata unavailable"
              : ""}
        </span>
        {pairUrl ? (
          <a
            href={pairUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex shrink-0 items-center gap-1 text-[0.65rem] font-medium text-muted-foreground hover:text-foreground"
          >
            DEX Screener <ExternalLink className="size-3" aria-hidden />
          </a>
        ) : (
          <span className="shrink-0 text-[0.65rem] text-muted-foreground">Chart: DEX Screener</span>
        )}
      </footer>
    </section>
  );
}
