"use client";

import { useState } from "react";
import { relativeTime } from "@robinhood-agent/shared";
import { cn } from "@/lib/utils";
import { formatChangePct, formatUsdCompact, formatUsdG } from "@/lib/terminal";
import type { TerminalUniverseToken } from "@/lib/terminal";

export type TerminalMarketRowVariant = "rail" | "picker";

/**
 * One Terminal market row (§22). RHJ reference value and DEX execution-market
 * data are distinct series, shown with their own provenance. Trade controls
 * only ever act on verified canonical assets.
 */
export function TerminalMarketRow({
  token,
  active,
  onSelect,
  variant = "rail",
}: {
  token: TerminalUniverseToken;
  active: boolean;
  onSelect: (token: TerminalUniverseToken) => void;
  variant?: TerminalMarketRowVariant;
}) {
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null);
  const showLogo = token.logoUrl !== null && token.logoUrl !== failedLogoUrl;
  const change = formatChangePct(token.dex.change24hPct);
  const reference = token.reference.priceUsd ? formatUsdG(token.reference.priceUsd) : "—";
  const dexPrice = token.dex.priceUsd ? formatUsdG(token.dex.priceUsd) : "—";
  const status = rowStatus(token);
  const picker = variant === "picker";
  const observed = token.dex.observedAt ? relativeTime(token.dex.observedAt) : null;
  const changeClass =
    change?.startsWith("+") ? "text-[#45e884]" : change?.startsWith("-") ? "text-[#f36c78]" : "text-muted-foreground";

  return (
    <button
      type="button"
      className={cn(
        "group w-full border border-transparent text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:border-border focus-visible:ring-2 focus-visible:ring-ring/25",
        active
          ? "border-border/70 bg-white/[0.055] shadow-[inset_2px_0_0_#ededed]"
          : "hover:border-border/35 hover:bg-white/[0.035]",
        picker
          ? "my-0.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-xl px-3 py-2.5 sm:grid-cols-[minmax(0,1.6fr)_minmax(6.4rem,0.6fr)_minmax(6.4rem,0.6fr)_minmax(8.25rem,0.7fr)]"
          : "flex min-h-14 items-center gap-2 rounded-lg px-2 py-1.5",
      )}
      onClick={() => onSelect(token)}
      aria-current={active ? "true" : undefined}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        {showLogo ? (
          // eslint-disable-next-line @next/next/no-img-element -- RHJ-hosted logos
          <img
            src={token.logoUrl as string}
            alt=""
            className={cn(
              "shrink-0 rounded-full bg-white/10 object-contain",
              picker ? "size-8" : "size-7",
            )}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailedLogoUrl(token.logoUrl)}
          />
        ) : (
          <span
            className={cn(
              "flex shrink-0 items-center justify-center rounded-full bg-secondary/80 font-bold text-muted-foreground",
              picker ? "size-8 text-xs" : "size-7 text-[0.65rem]",
            )}
            aria-hidden
          >
            {token.symbol.slice(0, 1)}
          </span>
        )}
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={cn("truncate leading-tight font-semibold", picker ? "text-sm" : "text-[0.82rem]")}>
              {token.symbol}
            </span>
            <StatusDot status={status.status} title={status.title} />
          </span>
          <span
            className={cn(
              "block truncate leading-tight text-muted-foreground",
              picker ? "mt-0.5 text-xs" : "text-[0.65rem]",
            )}
          >
            {token.name}
          </span>
          {!picker ? (
            <span className="mt-0.5 flex items-center gap-1.5 text-[0.6rem] leading-none">
              <span className={changeClass}>{change ?? "—"}</span>
              <span className="text-muted-foreground">{formatUsdCompact(token.dex.liquidityUsd)}</span>
            </span>
          ) : null}
        </span>
      </span>

      {picker ? (
        <>
          <PriceCell value={reference} label="RHJ" />
          <PriceCell value={dexPrice} label="USDG" className="hidden sm:block" />
          <span className="hidden min-w-0 flex-col items-end gap-0.5 text-right text-[0.68rem] sm:flex">
            <span className={cn("font-medium tabular-nums", changeClass)}>{change ?? "—"}</span>
            <span className="text-muted-foreground">{formatUsdCompact(token.dex.liquidityUsd)} liquidity</span>
            <span className="max-w-full truncate text-muted-foreground">{observed ?? "No DEX observation"}</span>
          </span>
          <span className="col-span-2 flex min-w-0 items-center gap-2 border-t border-border/35 pt-2 text-[0.65rem] sm:hidden">
            <span className="shrink-0 text-muted-foreground">DEX {dexPrice} USDG</span>
            <span className={cn("shrink-0 font-medium", changeClass)}>{change ?? "—"}</span>
            <span className="min-w-0 truncate text-muted-foreground">
              {formatUsdCompact(token.dex.liquidityUsd)} liquidity{observed ? ` · ${observed}` : ""}
            </span>
          </span>
        </>
      ) : (
        <span className="ml-auto flex shrink-0 flex-col items-end text-right">
          <span className="font-mono text-[0.78rem] font-medium leading-tight tabular-nums">{reference}</span>
          <span className="text-[0.58rem] leading-tight text-muted-foreground">RHJ</span>
          <span className="mt-0.5 font-mono text-[0.64rem] leading-tight text-muted-foreground tabular-nums">
            DEX {dexPrice}
          </span>
        </span>
      )}
    </button>
  );
}

function PriceCell({ value, label, className }: { value: string; label: string; className?: string }) {
  return (
    <span className={cn("justify-self-end text-right", className)}>
      <span className="block font-mono text-[0.82rem] font-medium tabular-nums">{value}</span>
      <span className="mt-0.5 block text-[0.61rem] text-muted-foreground">{label}</span>
    </span>
  );
}

/** Per-row market status (§22): halted / inactive / stale / no direct pair / active. */
function rowStatus(token: TerminalUniverseToken): {
  status: "halted" | "inactive" | "stale" | "no_pair" | "thin" | "active";
  title: string;
} {
  if (token.status === "halted") {
    return { status: "halted", title: "Robinhood reports an active trading halt for this Stock Token." };
  }
  if (token.status === "inactive" || token.reference.health === "unavailable") {
    return { status: "inactive", title: "This Stock Token is inactive or its reference quote is unavailable." };
  }
  if (token.reference.health === "stale") {
    return { status: "stale", title: "The last RHJ reference quote is older than 45 seconds." };
  }
  if (token.dex.status === "stale") {
    return { status: "stale", title: "The selected DEX Screener market metadata is stale." };
  }
  if (token.dex.status === "no_pair" || token.dex.status === "unavailable") {
    return {
      status: "no_pair",
      title: "No canonical Stock Token/USDG direct pair is indexed. An aggregator may still find a route.",
    };
  }
  const liquidity = token.dex.liquidityUsd ? Number.parseFloat(token.dex.liquidityUsd) : Number.NaN;
  if (Number.isFinite(liquidity) && liquidity < 1_000) {
    return {
      status: "thin",
      title: `Direct Stock Token/USDG pair is fresh but thin (${formatUsdCompact(token.dex.liquidityUsd)} liquidity).`,
    };
  }
  return { status: "active", title: "Active — reference and DEX market data available." };
}

function StatusDot({
  status,
  title,
}: {
  status: "halted" | "inactive" | "stale" | "no_pair" | "thin" | "active";
  title: string;
}) {
  const color =
    status === "active"
      ? "bg-[#45e884]"
      : status === "stale"
        ? "bg-amber-300"
        : status === "thin"
          ? "bg-amber-300"
          : status === "no_pair"
            ? "bg-amber-300/70"
            : status === "halted"
              ? "bg-[#f36c78]"
              : "bg-muted-foreground/60";
  return <span className={`block size-1.5 shrink-0 rounded-full ${color}`} title={title} aria-label={title} />;
}
