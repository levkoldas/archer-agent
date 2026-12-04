"use client";

import { AlertTriangle, ArrowLeft, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatUsdCompact, formatUsdG, shortAddress, type TerminalMarketResponse } from "@/lib/terminal";
import { TerminalSourceBadge } from "./terminal-source-badge";
import { relativeTime } from "@robinhood-agent/shared";

/**
 * Asset header (§23). RHJ reference (USD) and DEX execution market (USDG) are
 * never silently merged — each block carries its provenance and freshness.
 * Includes the RHJ UID, canonical contract, current/pending multiplier and
 * a Blockscout link.
 */
export function TerminalAssetHeader({
  market,
  onBack,
}: {
  market: TerminalMarketResponse | undefined;
  onBack?: () => void;
}) {
  const asset = market?.asset;
  const reference = market?.reference;
  const dex = market?.dex;
  if (!asset) {
    return (
      <div className="rounded-xl border border-border/55 bg-card/45 p-4">
        <p className="text-sm text-muted-foreground">Select a Stock Token to begin.</p>
      </div>
    );
  }

  const buyReference = reference?.rhjTokenReference.buyReferenceUsd
    ? formatUsdG(reference.rhjTokenReference.buyReferenceUsd, 2)
    : "—";
  const sellReference = reference?.rhjTokenReference.sellReferenceUsd
    ? formatUsdG(reference.rhjTokenReference.sellReferenceUsd, 2)
    : "—";

  return (
    <div className="rounded-xl border border-border/55 bg-card/45 p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {onBack ? (
            <div className="xl:hidden">
              <Button type="button" variant="ghost" size="icon-sm" onClick={onBack} aria-label="Back to market list">
                <ArrowLeft className="size-4" />
              </Button>
            </div>
          ) : null}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-semibold tracking-[-0.02em]">{asset.symbol}</h2>
              <span className="text-xs text-muted-foreground">Stock Token</span>
              {asset.status !== "active" ? (
                <Badge variant="secondary" className="whitespace-nowrap">
                  {asset.status}
                </Badge>
              ) : null}
            </div>
            <p className="truncate text-sm text-muted-foreground">{asset.name}</p>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 text-[0.68rem] text-muted-foreground">
          <span className="flex items-center gap-1">
            Robinhood Chain · 4663 ·{" "}
            <a
              href={`https://robinhoodchain.blockscout.com/token/${asset.tokenAddress}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono hover:underline"
            >
              {shortAddress(asset.tokenAddress)}
            </a>
            <ExternalLink className="size-3" aria-hidden />
          </span>
          <span className="font-mono" title="Robinhood RHJ asset UID">
            RHJ UID {asset.uid.slice(0, 12)}…
          </span>
        </div>
      </div>

      {asset.pendingMultiplier ? (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          <AlertTriangle className="size-3.5 shrink-0" />
          Corporate action pending — the Stock Token share-equivalent multiplier is scheduled to change. Raw token
          balances and swap amounts are unaffected.
        </div>
      ) : null}

      {asset.tradingCapabilities.length > 0 ? (
        <p className="text-[0.68rem] leading-relaxed text-muted-foreground">
          Underlying market capabilities: {asset.tradingCapabilities.map((cap) => cap.capability).join(" · ")} — these
          describe the underlying equity and are not Robinhood Chain market hours.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-xs text-muted-foreground">RHJ reference</span>
          </div>
          <div className="font-mono text-lg font-semibold tabular-nums">
            {buyReference}
            <span className="ml-1 text-xs font-normal text-muted-foreground">USD</span>
          </div>
          <div className="text-[0.65rem] text-muted-foreground">
            Buy {buyReference} · Sell {sellReference}
          </div>
          <div className="mt-1">
            <TerminalSourceBadge source="rhj" generatedAt={reference?.rhjTokenReference.generatedAt ?? null} />
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs text-muted-foreground">DEX market</div>
          <div className="font-mono text-lg font-semibold tabular-nums">
            {dex?.priceUsdG ? formatUsdG(dex.priceUsdG) : "—"}
            <span className="ml-1 text-xs font-normal text-muted-foreground">USDG</span>
          </div>
          <div className="text-[0.65rem] text-muted-foreground">
            Liquidity {formatUsdCompact(dex?.liquidityUsd)} · 24h vol {formatUsdCompact(dex?.volume24hUsd)}
          </div>
          <div className="mt-1">
            <TerminalSourceBadge source="dex" generatedAt={dex?.observedAt ?? null} />
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs text-muted-foreground">Current multiplier</div>
          <div className="font-mono text-lg font-semibold tabular-nums">{asset.currentMultiplier ?? "—"}</div>
          <div className="text-[0.65rem] text-muted-foreground">
            1 Stock Token = {asset.currentMultiplier ?? "?"} share-equivalents
          </div>
        </div>
        <div>
          <div className="mb-1 text-xs text-muted-foreground">Pair</div>
          <div className="font-mono text-lg font-semibold tabular-nums">USDG</div>
          <div className="text-[0.65rem] text-muted-foreground">
            {dex?.pairId ? (
              dex.pairUrl ? (
                <a
                  href={dex.pairUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-foreground"
                >
                  {dex.dexId ? `${dex.dexId} · ` : ""}pair {dex.pairId.slice(0, 10)}…
                  <ExternalLink className="size-2.5" aria-hidden />
                </a>
              ) : (
                <>{dex.dexId ? `${dex.dexId} · ` : ""}pair {dex.pairId.slice(0, 10)}…</>
              )
            ) : (
              "Direct pair unavailable"
            )}
            {dex?.observedAt ? ` · ${relativeTime(dex.observedAt)}` : ""}
          </div>
        </div>
      </div>
    </div>
  );
}
