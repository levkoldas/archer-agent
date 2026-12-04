"use client";
import { AnalysisLink } from "@/components/token-analysis/analysis-link";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, LineChart, Quote } from "lucide-react";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StockTokenHealthBadge } from "@/components/stocks/stock-token-health-badge";
import { StockTokenDexChart } from "@/components/stocks/stock-token-dex-chart";
import {
  formatChangePct,
  formatRhjVolume,
  formatUsdCompact,
  formatUsdPrice,
  type StockTokenOverviewRow,
  type StockTokenRhjPriceResponse,
} from "@/lib/stocks";
import { relativeTime } from "@robinhood-agent/shared";

/**
 * Selected Stock Token detail surface (§26). Three conceptual sections, each
 * labeled with its provenance:
 *  1. Header — RHJ reference price + reference health.
 *  2. Robinhood RHJ reference card — underlying quote, multiplier,
 *     token-equivalent values, halt state, timestamps.
 *  3. DEX market card — selected DEX Screener pair execution market.
 * Below them the embedded DEX Screener chart (with local sampled fallback).
 * RHJ reference values and DEX execution prices are never presented as the
 * same series. The surface renders below the Stock Tokens table at full
 * content width (not a sidebar).
 */
export function StockTokenDetail({
  symbol,
  row,
  onBack,
}: {
  symbol: string;
  row: StockTokenOverviewRow | undefined;
  onBack?: () => void;
}) {
  const queryKeys = useQueryKeys();
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null);

  // Live Robinhood RHJ underlying quote. A browser refreshing every 15 seconds
  // never touches Robinhood: the BFF reads the worker-owned Valkey snapshot.
  const addressQuery = row ? `?tokenAddress=${encodeURIComponent(row.tokenAddress)}` : "";
  const prices = useApiQuery<StockTokenRhjPriceResponse>(
    queryKeys.stockPrices(symbol, row?.tokenAddress),
    `/api/stocks/${encodeURIComponent(symbol)}/prices${addressQuery}`,
    { staleTime: 10_000, refetchInterval: 15_000 },
  );

  const reference = row?.reference;
  const dex = row?.dex;
  const change24h = formatChangePct(dex?.change24hPct ?? null);
  const premium = computeDexPremium(dex?.priceUsd ?? null, reference?.priceUsd ?? null);

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {onBack ? (
            <div className="lg:hidden">
              <Button type="button" variant="ghost" size="icon-sm" onClick={onBack} aria-label="Back to Stock Tokens">
                <ArrowLeft className="size-4" />
              </Button>
            </div>
          ) : null}
          {row?.logoUrl && row.logoUrl !== failedLogoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- RHJ-hosted logos, no next/image remote allowlist
            <img
              src={row.logoUrl}
              alt=""
              className="size-9 shrink-0 rounded-full bg-white/10 object-contain"
              referrerPolicy="no-referrer"
              onError={() => setFailedLogoUrl(row.logoUrl)}
            />
          ) : (
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary/80 text-xs font-bold text-muted-foreground">
              {symbol.slice(0, 1)}
            </span>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold tracking-[-0.02em]">{symbol}</h2>
              <StockTokenHealthBadge health={reference?.health} />
            </div>
            <p className="truncate text-sm text-muted-foreground">{row?.name ?? "Robinhood Stock Token"}</p>
          </div>
        </div>
        {row ? (
          <Link
            href={
              row.uid
                ? `/terminal?asset=${encodeURIComponent(row.uid)}`
                : `/terminal?symbol=${encodeURIComponent(symbol)}`
            }
            prefetch={false}
            className="text-sm whitespace-nowrap text-primary hover:underline"
          >
            Trade this Stock Token →
          </Link>
        ) : null}
      </div>

      <AnalysisLink address={row?.tokenAddress} />
      {/* Header: RHJ reference price (§26). */}
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-mono text-3xl font-semibold tracking-[-0.02em] tabular-nums">
          {formatUsdPrice(reference?.priceUsd)}
        </span>
        {change24h ? (
          <span className={change24h.startsWith("+") ? "text-[#45e884]" : "text-[#f36c78]"}>
            {change24h} <span className="text-xs text-muted-foreground">DEX 24h</span>
          </span>
        ) : null}
        {reference?.observedAt ? (
          <span className="text-xs text-muted-foreground">RHJ observed {relativeTime(reference.observedAt)}</span>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Quote className="size-3.5" />
        Robinhood RHJ reference value · midpoint × current multiplier
      </div>

      <RhjReferenceCard symbol={symbol} prices={prices.data} loading={prices.isPending} error={prices.error} />

      <DexMarketCard symbol={symbol} dex={dex} premium={premium} />

      <StockTokenDexChart symbol={symbol} tokenAddress={row?.tokenAddress ?? prices.data?.tokenAddress} />
    </div>
  );
}

/**
 * Robinhood RHJ reference card (§26). Explicitly explains that Stock
 * Token-equivalent values are derived by applying Robinhood's current
 * multiplier to the RHJ underlying-equity quote.
 */
function RhjReferenceCard({
  symbol,
  prices,
  loading,
  error,
}: {
  symbol: string;
  prices: StockTokenRhjPriceResponse | undefined;
  loading: boolean;
  error: Error | null;
}) {
  const unavailable = error !== null && !loading;
  return (
    <div className="rounded-xl border border-border/55 bg-card/45 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Robinhood RHJ reference</h3>
        {prices?.freshness.status === "stale" ? (
          <Badge
            variant="secondary"
            className="cursor-default whitespace-nowrap"
            title="The last successful RHJ sample is older than 45 seconds; the value may be outdated."
          >
            Stale
          </Badge>
        ) : null}
      </div>

      {prices?.quote.isTradingHalt === true ? (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          <AlertTriangle className="size-3.5 shrink-0" />
          Underlying trading halted — the bid/ask may not be actionable.
        </div>
      ) : null}

      {loading && !prices ? (
        <div className="h-20 animate-pulse rounded-lg bg-white/[0.02]" />
      ) : unavailable && !prices ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Robinhood RHJ live quote is not available yet for {symbol}. The worker is still collecting its first snapshot;
          check back shortly.
        </p>
      ) : prices ? (
        <RhjReferenceValues prices={prices} />
      ) : (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Robinhood RHJ live quote is not available yet for {symbol}.
        </p>
      )}
    </div>
  );
}

function RhjReferenceValues({ prices }: { prices: StockTokenRhjPriceResponse }) {
  const { quote, derived } = prices;
  const volume = formatRhjVolume(quote.dailyTradingVolume);
  const tokenEquivalentMid = prices.stockTokenEquivalent?.midUsd
    ? formatUsdPrice(prices.stockTokenEquivalent.midUsd)
    : "—";
  const volumeTitle =
    quote.dailyTradingVolume === "0" || quote.dailyTradingVolume === null
      ? "RHJ reports zero when daily volume is unavailable."
      : undefined;

  return (
    <>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-4">
        <Detail label="Underlying bid" value={formatUsdPrice(quote.bid)} mono />
        <Detail label="Underlying ask" value={formatUsdPrice(quote.ask)} mono />
        <Detail label="Underlying midpoint" value={formatUsdPrice(derived.mid)} mono />
        <Detail label="Current multiplier" value={prices.stockTokenEquivalent?.currentMultiplier ?? "—"} mono />
        <Detail label="Token-equivalent bid" value={formatUsdPrice(prices.stockTokenEquivalent?.bidUsd)} mono />
        <Detail label="Token-equivalent ask" value={formatUsdPrice(prices.stockTokenEquivalent?.askUsd)} mono />
        <Detail label="Reference midpoint" value={tokenEquivalentMid} mono />
        <Detail label="Daily underlying volume" value={volume} title={volumeTitle} />
        <Detail label="Trading halt" value={quote.isTradingHalt === true ? "Yes" : "No"} />
        <Detail label="RHJ generated" value={quote.generatedAt ? relativeTime(quote.generatedAt) : "—"} />
        <Detail label="Archer observed" value={relativeTime(prices.observedAt)} />
        <Detail
          label="Spread"
          value={
            derived.spread !== null && derived.spreadBps !== null
              ? `$${derived.spread} / ${derived.spreadBps} bps`
              : "—"
          }
          mono
        />
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Stock Token-equivalent values are derived by applying Robinhood&apos;s current multiplier to the RHJ
        underlying-equity quote (raw bid/ask from RHJ REST). This is the reference value — not a DEX execution price.
      </p>
    </>
  );
}

/**
 * DEX market card (§26): selected DEX Screener pair execution market.
 * Optionally shows the market/reference divergence — explicitly labeled as a
 * divergence, never an arbitrage opportunity.
 */
function DexMarketCard({
  symbol,
  dex,
  premium,
}: {
  symbol: string;
  dex: StockTokenOverviewRow["dex"] | undefined;
  premium: string | null;
}) {
  if (!dex || (dex.status !== "active" && dex.status !== "stale" && dex.status !== "unavailable")) {
    return (
      <div className="rounded-xl border border-border/55 bg-card/45 p-4">
        <div className="mb-2 flex items-center gap-2">
          <LineChart className="size-4" />
          <h3 className="text-sm font-semibold">DEX market</h3>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {dex?.status === "no_pair" || dex === undefined
            ? "No canonical Stock Token/USDG market is currently indexed by DEX Screener."
            : "DEX market data is initializing."}
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border/55 bg-card/45 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <LineChart className="size-4" /> DEX market
        </h3>
        {dex.status === "stale" ? (
          <Badge variant="secondary" className="cursor-default whitespace-nowrap" title="DEX Screener data is delayed">
            Delayed
          </Badge>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-4">
        <Detail label="DEX market price" value={formatUsdPrice(dex.priceUsd)} mono />
        <Detail label="DEX" value={dex.dexId ?? "—"} />
        <Detail label="Pair" value={dex.pairId ? `${symbol} / USDG` : "—"} />
        <Detail label="Liquidity" value={formatUsdCompact(dex.liquidityUsd)} mono />
        <Detail label="24h DEX volume" value={formatUsdCompact(dex.volume24hUsd)} mono />
        <Detail label="24h DEX change" value={formatChangePct(dex.change24hPct) ?? "—"} />
        <Detail label="7d DEX change" value={formatChangePct(dex.change7dPct) ?? "—"} />
        <Detail label="Last DEX observation" value={dex.observedAt ? relativeTime(dex.observedAt) : "—"} />
      </dl>

      {premium !== null ? (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          DEX market price is {premium} relative to the RHJ reference price. This is a market/reference divergence — not
          an arbitrage opportunity.
        </p>
      ) : (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          Selected DEX Screener {symbol} / USDG pair execution market. DEX data and chart: DEX Screener. The RHJ
          reference price is the reference value; the DEX price is the actual onchain execution market.
        </p>
      )}
    </div>
  );
}

/**
 * ((dexPriceUsd / referencePriceUsd) - 1) × 100 when both are current and
 * positive. Display-only divergence metric (same float pattern as
 * `formatChangePct`); business arithmetic lives server-side in Decimal.
 */
function computeDexPremium(dexPriceUsd: string | null, referencePriceUsd: string | null): string | null {
  if (!dexPriceUsd || !referencePriceUsd) return null;
  const dexPrice = Number.parseFloat(dexPriceUsd);
  const referencePrice = Number.parseFloat(referencePriceUsd);
  if (!Number.isFinite(dexPrice) || !Number.isFinite(referencePrice)) return null;
  if (dexPrice <= 0 || referencePrice <= 0) return null;
  const ratio = (dexPrice / referencePrice - 1) * 100;
  return `${ratio >= 0 ? "+" : ""}${ratio.toFixed(2)}%`;
}

function Detail({
  label,
  value,
  mono = false,
  title,
}: {
  label: string;
  value: string;
  mono?: boolean;
  title?: string | undefined;
}) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3" title={title}>
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className={`min-w-0 truncate text-right ${mono ? "font-mono text-xs" : "text-xs font-medium"}`}>{value}</dd>
    </div>
  );
}
