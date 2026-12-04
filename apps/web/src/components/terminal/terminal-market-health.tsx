"use client";

import type { TerminalMarketHealth } from "@robinhood-agent/shared";
import { formatUsdCompact, type TerminalMarketResponse } from "@/lib/terminal";

const THIN_DIRECT_PAIR_LIQUIDITY_USD = 1_000;

/**
 * Independent market-health model (§55). RHJ reference health, DEX direct-pair
 * health and execution availability are modelled separately so one degraded
 * source never collapses the whole page into an error.
 */
export function TerminalMarketHealth({
  health,
  dex,
}: {
  health: TerminalMarketHealth;
  dex?: TerminalMarketResponse["dex"] | null;
}) {
  const liquidity = dex?.liquidityUsd ? Number.parseFloat(dex.liquidityUsd) : Number.NaN;
  const thinDirectPair =
    health.dex === "healthy" && Number.isFinite(liquidity) && liquidity < THIN_DIRECT_PAIR_LIQUIDITY_USD;

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[0.68rem]">
      <HealthPill
        tone={
          health.rhj === "healthy" ? "ok" : health.rhj === "halted" ? "warn" : health.rhj === "stale" ? "warn" : "bad"
        }
        label={
          health.rhj === "healthy"
            ? "RHJ reference healthy"
            : health.rhj === "halted"
              ? "RHJ halted"
              : health.rhj === "stale"
                ? "RHJ reference stale"
                : "RHJ reference unavailable"
        }
        title="Robinhood RHJ reference pipeline status"
      />
      <HealthPill
        tone={health.dex === "healthy" ? (thinDirectPair ? "warn" : "ok") : health.dex === "stale" ? "warn" : "bad"}
        label={
          health.dex === "healthy"
            ? thinDirectPair
              ? `DEX pair thin · ${formatUsdCompact(dex?.liquidityUsd)}`
              : "DEX pair healthy"
            : health.dex === "stale"
              ? "DEX pair stale"
              : health.dex === "direct_pair_unavailable"
                ? "Direct pair unavailable"
                : "DEX market unavailable"
        }
        title={
          thinDirectPair
            ? "Selected Stock Token/USDG pair is fresh but has very little direct liquidity. Firm execution may use another route."
            : "Selected DEX Screener execution-market pair. A missing direct pair never means no executable route."
        }
      />
      <HealthPill
        tone={health.execution === "available" ? "ok" : "muted"}
        label={
          health.execution === "available"
            ? "Execution available"
            : health.execution === "provider_degraded"
              ? "Execution provider degraded"
              : health.execution === "no_route"
                ? "No route"
                : "Execution unknown"
        }
        title="Firm execution route availability — established only when you review a trade"
      />
    </div>
  );
}

function HealthPill({ tone, label, title }: { tone: "ok" | "warn" | "bad" | "muted"; label: string; title: string }) {
  const color =
    tone === "ok"
      ? "text-[#45e884] bg-[#45e884]/10"
      : tone === "warn"
        ? "text-amber-300 bg-amber-500/10"
        : tone === "bad"
          ? "text-[#f36c78] bg-[#f36c78]/10"
          : "text-muted-foreground bg-secondary/60";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${color}`} title={title}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {label}
    </span>
  );
}
