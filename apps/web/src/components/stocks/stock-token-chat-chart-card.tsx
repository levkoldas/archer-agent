"use client";

import Link from "next/link";
import { ArrowUpRight, LineChart, ListTree, SearchX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { StockTokenChartArtifact } from "@/lib/stock-token-agent-artifacts";
import { StockTokenDexChart } from "@/components/stocks/stock-token-dex-chart";

/**
 * Inline Stock Token chart card for the Agent conversation (§53-§58).
 *
 * Renders the versioned `stock_token_chart` presentation artifact:
 *  - `resolved` — canonical symbol/name, Dexscreener provenance, the existing
 *    `StockTokenDexChart` (BFF-backed, `refetchInterval={false}`), and a
 *    `/stocks?symbol=...` deep link.
 *  - `ambiguous` / `not_found` / `unavailable` — lightweight states; no chart,
 *    no iframe, no browser-side candidate selection.
 *
 * This component never selects DEX pairs, calculates RHJ prices, builds
 * Dexscreener URLs, calls Dexscreener REST, persists candles, or ranks pools
 * (§53). It only renders what the artifact declares and mounts the existing
 * chart implementation.
 *
 * Viewport-aware iframe lifecycle (§66-§67): an IntersectionObserver with a
 * generous preload margin mounts/unmounts the heavy chart so historical
 * offscreen chart cards never keep every cross-origin iframe alive. The
 * TanStack query cache (keyed `["stocks","chart",symbol]`) makes remounting
 * cheap (§68). When IntersectionObserver is unavailable the chart mounts
 * unconditionally.
 */

type ResolvedArtifact = Extract<StockTokenChartArtifact, { resolution: "resolved" }>;
type AmbiguousArtifact = Extract<StockTokenChartArtifact, { resolution: "ambiguous" }>;
type NotFoundArtifact = Extract<StockTokenChartArtifact, { resolution: "not_found" }>;

const CHART_MOUNT_MARGIN = "500px 0px";

/** Mount heavy chart content only while the card is at/near the viewport. */
function useNearViewport() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      // Graceful fallback: mount the chart unconditionally. Scheduled outside
      // the effect body to avoid cascading synchronous renders.
      const timer = window.setTimeout(() => setNear(true), 0);
      return () => window.clearTimeout(timer);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setNear(entry.isIntersecting);
      },
      { rootMargin: CHART_MOUNT_MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return { ref, near };
}

function ResolvedChartCard({ artifact }: { artifact: ResolvedArtifact }) {
  const { ref, near } = useNearViewport();
  // Browser-owned application navigation is constructed locally and never
  // persisted in the artifact (§30). `/prices` redirects to `/stocks`, so the
  // deep link always targets the canonical workspace (§2.1).
  const stocksHref = `/stocks?symbol=${encodeURIComponent(artifact.symbol)}`;

  return (
    <div ref={ref} className="stock-token-chat-chart">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold tracking-[-0.01em]">
            {artifact.symbol} · {artifact.name}
          </p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LineChart className="size-3.5 shrink-0" />
            DEX execution-market chart · DEX Screener
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <Link
            href={`/terminal?symbol=${encodeURIComponent(artifact.symbol)}`}
            prefetch={false}
            className="inline-flex shrink-0 items-center gap-1 text-xs text-primary transition-colors hover:underline"
          >
            Trade <ArrowUpRight className="size-3.5" />
          </Link>
          <Link
            href={stocksHref}
            prefetch={false}
            className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            Open in Stock Tokens <ArrowUpRight className="size-3.5" />
          </Link>
        </div>
      </div>
      {near ? (
        <StockTokenDexChart symbol={artifact.symbol} refetchInterval={false} />
      ) : (
        <div className="stock-token-chart-placeholder" aria-hidden="true" />
      )}
    </div>
  );
}

function AmbiguousChartCard({ artifact }: { artifact: AmbiguousArtifact }) {
  return (
    <div className="stock-token-chat-chart">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <ListTree className="size-4 shrink-0" /> Multiple Stock Tokens matched “{artifact.query}”
      </p>
      <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
        {artifact.candidates.map((candidate) => (
          <li key={candidate.symbol} className="flex items-baseline gap-2">
            <span className="font-mono font-medium text-foreground/80">{candidate.symbol}</span>
            <span>{candidate.name}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">
        Try a more specific ticker or company name, and no chart will be opened until you pick one.
      </p>
    </div>
  );
}

function NotFoundChartCard({ artifact }: { artifact: NotFoundArtifact }) {
  return (
    <div className="stock-token-chat-chart">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <SearchX className="size-4 shrink-0" /> No canonical Robinhood Stock Token matched “{artifact.query}”
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        No canonical Robinhood Stock Token matched this request. Check the ticker or company name and try again.
      </p>
    </div>
  );
}

function UnavailableChartCard() {
  return (
    <div className="stock-token-chat-chart">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <SearchX className="size-4 shrink-0" /> Stock Token chart lookup is temporarily unavailable.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">Try again in a moment.</p>
    </div>
  );
}

export function StockTokenChatChartCard({ artifact }: { artifact: StockTokenChartArtifact }) {
  switch (artifact.resolution) {
    case "resolved":
      return <ResolvedChartCard artifact={artifact} />;
    case "ambiguous":
      return <AmbiguousChartCard artifact={artifact} />;
    case "not_found":
      return <NotFoundChartCard artifact={artifact} />;
    case "unavailable":
      return <UnavailableChartCard />;
  }
}
