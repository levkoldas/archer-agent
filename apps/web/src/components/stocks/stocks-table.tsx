"use client";

import { useState } from "react";
import Link from "next/link";
import type { ColumnDef, Row } from "@tanstack/react-table";
import { VirtualTable } from "@/components/ui/virtual-table";
import { StockTokenHealthBadge } from "@/components/stocks/stock-token-health-badge";
import { StockTokenSparkline } from "@/components/stocks/stock-token-sparkline";
import { formatChangePct, formatUsdPrice, type StockTokenOverviewRow } from "@/lib/stocks";
import type { TableFeaturesForSorting } from "@/lib/table";
import { relativeTime } from "@robinhood-agent/shared";

function numericSortingFn(
  rowA: Row<TableFeaturesForSorting, StockTokenOverviewRow>,
  rowB: Row<TableFeaturesForSorting, StockTokenOverviewRow>,
  columnId: string,
): number {
  const a = Number(rowA.getValue(columnId));
  const b = Number(rowB.getValue(columnId));
  if (!Number.isFinite(a)) return 1;
  if (!Number.isFinite(b)) return -1;
  return a - b;
}

function ChangeCell({ value }: { value: string | null }) {
  const formatted = formatChangePct(value);
  if (formatted === null) return <span className="text-muted-foreground">—</span>;
  const positive = formatted.startsWith("+");
  return (
    <span className={positive ? "text-[#45e884]" : "text-[#f36c78]"}>
      {positive ? "▲ " : "▼ "}
      {formatted}
    </span>
  );
}

function TokenCell({ row }: { row: StockTokenOverviewRow }) {
  // Track the failed URL, not a boolean, so virtualized rows reused across
  // symbols re-attempt a new logo instead of permanently showing the fallback.
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null);
  const showLogo = row.logoUrl !== null && row.logoUrl !== failedLogoUrl;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {showLogo ? (
        // eslint-disable-next-line @next/next/no-img-element -- RHJ-hosted logos, no next/image remote allowlist
        <img
          src={row.logoUrl as string}
          alt=""
          className="size-7 shrink-0 rounded-full bg-white/10 object-contain"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedLogoUrl(row.logoUrl)}
        />
      ) : (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-secondary/80 text-[0.65rem] font-bold text-muted-foreground">
          {row.symbol.slice(0, 1)}
        </span>
      )}
      <div className="min-w-0">
        <div className="truncate font-semibold tracking-[-0.01em]">{row.symbol}</div>
        <div className="truncate text-xs text-muted-foreground">{row.name}</div>
      </div>
    </div>
  );
}

const COLUMNS: ColumnDef<TableFeaturesForSorting, StockTokenOverviewRow, unknown>[] = [
  {
    id: "token",
    header: "Token",
    accessorFn: (row) => row.symbol,
    cell: (info) => <TokenCell row={info.row.original} />,
  },
  {
    id: "referencePrice",
    header: () => <span title="Robinhood RHJ midpoint × current multiplier (robinhood_rhj_rest)">Reference price</span>,
    accessorFn: (row) => (row.reference.priceUsd ? Number.parseFloat(row.reference.priceUsd) : Number.NaN),
    sortFn: numericSortingFn,
    cell: (info) => (
      <span className="font-mono text-[0.82rem] font-medium tabular-nums">
        {formatUsdPrice(info.row.original.reference.priceUsd)}
      </span>
    ),
  },
  {
    id: "change24h",
    header: () => <span title="Selected DEX Screener pair 24h price change (dexscreener)">DEX 24h</span>,
    accessorFn: (row) => (row.dex.change24hPct ? Number.parseFloat(row.dex.change24hPct) : Number.NaN),
    sortFn: numericSortingFn,
    cell: (info) => <ChangeCell value={info.row.original.dex.change24hPct} />,
  },
  {
    id: "change7d",
    header: () => <span title="Selected DEX Screener pair 7d change from locally accumulated 1h history">DEX 7d</span>,
    accessorFn: (row) => (row.dex.change7dPct ? Number.parseFloat(row.dex.change7dPct) : Number.NaN),
    sortFn: numericSortingFn,
    cell: (info) => <ChangeCell value={info.row.original.dex.change7dPct} />,
  },
  {
    id: "health",
    header: "Status",
    accessorFn: (row) => row.reference.health,
    cell: (info) => <StockTokenHealthBadge health={info.row.original.reference.health} />,
  },
  {
    id: "updated",
    header: () => <span title="Last Robinhood RHJ observation">Last RHJ update</span>,
    accessorFn: (row) => (row.reference.observedAt ? Date.parse(row.reference.observedAt) : Number.NaN),
    sortFn: numericSortingFn,
    cell: (info) => (
      <span className="text-xs whitespace-nowrap text-muted-foreground">
        {info.row.original.reference.observedAt ? relativeTime(info.row.original.reference.observedAt) : "—"}
      </span>
    ),
  },
  {
    id: "sparkline",
    header: () => <span title="Selected DEX Screener pair sampled history">DEX trend</span>,
    accessorFn: (row) =>
      row.dex.sparkline.length > 0 ? row.dex.sparkline[row.dex.sparkline.length - 1]!.priceUsd : "",
    cell: (info) => <StockTokenSparkline points={info.row.original.dex.sparkline} />,
  },
  {
    id: "research",
    header: "Research",
    accessorFn: (row) => row.researchSecurityId ?? "",
    enableSorting: false,
    cell: (info) =>
      info.row.original.researchSecurityId ? (
        <Link
          href={`/research/${info.row.original.researchSecurityId}`}
          // Dozens of these links render per table; default prefetch would run
          // a session-check per link on viewport entry.
          prefetch={false}
          className="text-xs whitespace-nowrap text-primary hover:underline"
          onClick={(event) => event.stopPropagation()}
        >
          Open research
        </Link>
      ) : (
        <span className="text-[0.68rem] text-muted-foreground" title="Identity resolution is pending">
          Pending
        </span>
      ),
  },
  {
    id: "trade",
    header: "Trade",
    accessorFn: (row) => row.uid ?? "",
    enableSorting: false,
    cell: (info) => {
      const row = info.row.original;
      const href = row.uid
        ? `/terminal?asset=${encodeURIComponent(row.uid)}`
        : `/terminal?symbol=${encodeURIComponent(row.symbol)}`;
      return (
        <Link
          href={href}
          prefetch={false}
          className="text-xs whitespace-nowrap text-primary hover:underline"
          onClick={(event) => event.stopPropagation()}
        >
          Trade
        </Link>
      );
    },
  },
];

/**
 * Virtualized Stock Token list (§24). Only visible rows exist in the DOM;
 * every row carries a cheap SVG sparkline rather than a chart instance.
 * `Reference price` is the RHJ midpoint × currentMultiplier; the DEX columns
 * describe the selected DEX Screener pair and are never labeled as changes
 * in the RHJ reference price.
 */
export function StocksTable({
  rows,
  selectedSymbol,
  onSelect,
  loading,
}: {
  rows: StockTokenOverviewRow[];
  selectedSymbol: string | null;
  onSelect: (symbol: string) => void;
  loading?: boolean;
}) {
  return (
    <VirtualTable
      columns={COLUMNS}
      data={rows}
      getRowId={(row) => row.symbol}
      columnWidths={["2.2fr", "1fr", "0.7fr", "0.7fr", "0.8fr", "0.9fr", "0.8fr", "0.9fr", "0.6fr"]}
      estimatedRowHeight={52}
      maxHeight={640}
      onRowClick={(row) => onSelect(row.symbol)}
      selectedRowId={selectedSymbol}
      loading={loading === true}
      empty={<div className="py-10 text-center text-sm text-muted-foreground">No Stock Tokens match this search.</div>}
    />
  );
}
