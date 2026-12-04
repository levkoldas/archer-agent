"use client";

import type { EquityHistoricals, EquityTaxLot, PortfolioPositionSnapshot, PortfolioSnapshot } from "@robinhood-agent/robinhood";
import { remainingFreshness } from "@/lib/observation-age";
import { useQueryClient } from "@tanstack/react-query";
import { useTable, flexRender, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, Bot, RefreshCw, WalletCards } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, apiErrorMessage, useQueryKeys, useApiQuery } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/datetime";
import { tableFeaturesForSorting, type TableFeaturesForSorting } from "@/lib/table";

// `lightweight-charts` is a heavy dependency that is only needed once a
// position is selected; load MarketChart (and the chart library) lazily so it
// is not part of the initial portfolio client graph.
const MarketChart = dynamic(() => import("./charts/market-chart").then((module) => module.MarketChart), {
  ssr: false,
  loading: () => (
    <div className="chart-frame chart-loading" aria-busy="true" aria-label="Loading market chart">
      <div className="chart-loading-line" />
      <div className="chart-loading-plot" />
    </div>
  ),
});

// Recharts (allocation donut) is code-split out of the initial portfolio
// bundle, matching the MarketChart treatment.
const AllocationChart = dynamic(() => import("./charts/allocation-chart").then((module) => module.AllocationChart), {
  ssr: false,
  loading: () => <div className="h-52 animate-pulse rounded-xl bg-white/[0.02]" />,
});

const quantity = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const emptyPositions: PortfolioPositionSnapshot[] = [];
const numericPositionColumn = (id: "lastPrice" | "averageBuyPrice" | "marketValue" | "dayPnl" | "unrealizedPnl") => ({
  id,
  accessorFn: (position: PortfolioPositionSnapshot) => position[id] === null ? undefined : Number(position[id]),
  sortUndefined: "last" as const,
});
const tone = (value: string | null) =>
  value === null ? "" : Number(value) > 0 ? "positive" : Number(value) < 0 ? "negative" : "";

export function PortfolioDashboard() {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refreshRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {
    refreshRequest.current?.abort();
    refreshRequest.current = null;
  }, []);
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const router = useRouter();

  const snapshot = useApiQuery<PortfolioSnapshot>(
    queryKeys.portfolio(),
    "/api/portfolio",
    { enabled: !refreshing },
  );
  const data = snapshot.data;
  const currency = data?.currency ?? "USD";
  const money = useMemo(() => new Intl.NumberFormat("en-US", { style: "currency", currency }), [currency]);
  const displayMoney = useCallback((value: string | null) => value === null ? "—" : money.format(Number(value)), [money]);
  const selected = selectedSymbol === null ? undefined : data?.positions.find(position => position.symbol === selectedSymbol);
  if (data && selectedSymbol !== null && !selected) setSelectedSymbol(null);

  const chart = useApiQuery<EquityHistoricals>(
    queryKeys.brokerageChart(selected?.symbol ?? ""),
    selected ? `/api/charts/${encodeURIComponent(selected.symbol)}?span=month&interval=day` : "/api/charts/none",
    { enabled: Boolean(selected) },
  );
  const chartData = chart.data;
  const chartError = chart.error ? apiErrorMessage(chart.error, "Market chart is unavailable right now.") : null;

  const taxLotsQuery = useApiQuery<{ taxLots: EquityTaxLot[] }>(
    queryKeys.taxLots(selected?.symbol ?? ""),
    selected
      ? `/api/positions/equities/${encodeURIComponent(selected.symbol)}/tax-lots`
      : "/api/positions/equities/none/tax-lots",
    { enabled: Boolean(selected), staleTime: 30_000 },
  );
  const taxLots = taxLotsQuery.data?.taxLots;
  const taxLotsError = taxLotsQuery.error ? apiErrorMessage(taxLotsQuery.error, "Tax lots are unavailable right now.") : null;
  const [sorting, setSorting] = useState<SortingState>([{ id: "marketValue", desc: true }]);

  async function refreshLive() {
    if (refreshRequest.current) return;
    const controller = new AbortController();
    refreshRequest.current = controller;
    setRefreshing(true);
    setRefreshError(null);
    try {
      await queryClient.cancelQueries({ queryKey: queryKeys.portfolio(), exact: true });
      const value = await apiFetch<PortfolioSnapshot>("/api/portfolio?refresh=1", { signal: controller.signal });
      if (refreshRequest.current !== controller) return;
      queryClient.setQueryData<PortfolioSnapshot>(queryKeys.portfolio(), previous =>
        previous?.connectionId === value.connectionId && BigInt(previous.readRevision) > BigInt(value.readRevision) ? previous : value,
      );
    } catch (error) {
      if (refreshRequest.current === controller) setRefreshError(apiErrorMessage(error, "Refresh failed. The previous observation is still shown."));
    } finally {
      if (refreshRequest.current === controller) {
        refreshRequest.current = null;
        setRefreshing(false);
      }
    }
  }

  function askAgentAbout(position: PortfolioPositionSnapshot) {
    const prompt = `Show me the ${position.symbol} position in my portfolio: quantity, average cost, market value, unrealized P&L, and how many shares are available to sell.`;
    router.push(`/agent?prompt=${encodeURIComponent(prompt)}`);
  }

  const columns: ColumnDef<TableFeaturesForSorting, PortfolioPositionSnapshot, unknown>[] = useMemo(
    () => [
      {
        accessorKey: "symbol",
        header: "Symbol",
        cell: ({ row }) => (
          <button className="text-button" type="button" onClick={() => setSelectedSymbol(row.original.symbol)}>
            <div className="symbol-cell">
              <strong>{row.original.symbol}</strong>
              <span>{quantity.format(Number(row.original.quantity))} shares</span>
            </div>
          </button>
        ),
      },
      { ...numericPositionColumn("lastPrice"), header: "Last", cell: ({ row }) => displayMoney(row.original.lastPrice) },
      {
        ...numericPositionColumn("averageBuyPrice"),
        header: "Avg cost",
        cell: ({ row }) => displayMoney(row.original.averageBuyPrice),
      },
      {
        ...numericPositionColumn("marketValue"),
        header: "Market value",
        cell: ({ row }) => <span className="tabular">{displayMoney(row.original.marketValue)}</span>,
      },
      {
        ...numericPositionColumn("dayPnl"),
        header: "Vs. prev. close",
        cell: ({ row }) => (
          <span className={`tabular ${tone(row.original.dayPnl)}`}>{displayMoney(row.original.dayPnl)}</span>
        ),
      },
      {
        ...numericPositionColumn("unrealizedPnl"),
        header: "Unrealized",
        cell: ({ row }) => (
          <span className={`tabular ${tone(row.original.unrealizedPnl)}`}>
            {displayMoney(row.original.unrealizedPnl)}
          </span>
        ),
      },
    ],
    [displayMoney],
  );

  const table = useTable({
    features: tableFeaturesForSorting,
    data: data?.positions ?? emptyPositions,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
  });

  if (!data && snapshot.isPending) {
    return (
      <div className="empty-panel compact">
        <strong>Loading your Robinhood account…</strong>
        <p>We are loading the latest balances and positions from Robinhood.</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="empty-panel compact">
        <strong>Portfolio unavailable</strong>
        <p>
          {snapshot.error
            ? apiErrorMessage(snapshot.error, "Portfolio data is unavailable right now.")
            : "Connect Robinhood from Connections to view your account."}
        </p>
      </div>
    );
  }

  const allocation = [
    { name: "Equities", value: data.allocation.equities, color: "#45e884" },
    { name: "Options", value: data.allocation.options, color: "#f2c94c" },
    { name: "Crypto", value: data.allocation.crypto, color: "#63b3ed" },
    { name: "Cash", value: data.allocation.cash, color: "#7f9088" },
  ];
  const chartAllocation = allocation.flatMap(slice => {
    const value = Number(slice.value);
    return value > 0 ? [{ ...slice, value }] : [];
  });
  const allocationIncomplete = allocation.some(slice => slice.value === null || Number(slice.value) < 0);

  return (
    <div className="portfolio-stack section-stack">
      <div className="portfolio-toolbar list-toolbar">
        <div className="account-identity">
          <WalletCards size={16} />
          <span>
            {data.account.nickname ?? "Robinhood account"} · •••• {data.account.last4}
          </span>
        </div>
        <button className="text-button" disabled={refreshing} onClick={() => void refreshLive()} type="button">
          <RefreshCw size={13} />
          {refreshing ? "Refreshing…" : "Refresh live"}
        </button>
      </div>
      {snapshot.error && (
        <p className="inline-notice">{apiErrorMessage(snapshot.error, "Portfolio data may be out of date.")}</p>
      )}
      {refreshError && <p className="inline-notice" role="status">{refreshError}</p>}
      <div className="metric-grid portfolio-metrics">
        <article className="metric-card">
          <span className="metric-label">Total value</span>
          <strong>{displayMoney(data.totalValue)}</strong>
          <span className="metric-detail">Latest account snapshot</span>
        </article>
        <article className="metric-card">
          <span className="metric-label">Buying power</span>
          <strong>{displayMoney(data.buyingPower)}</strong>
          <span className="metric-detail">Available for new orders</span>
        </article>
        <article className="metric-card">
          <span className="metric-label">Cash</span>
          <strong>{displayMoney(data.cash)}</strong>
          <span className="metric-detail">Uninvested balance</span>
        </article>
        <article className="metric-card">
          <span className="metric-label">Positions</span>
          <strong>{data.positions.length}</strong>
          <span className="metric-detail">Open equity holdings</span>
        </article>
      </div>
      <div className="two-column portfolio-lower">
        <article className="data-panel allocation-panel">
          <div className="panel-heading">
            <span>Allocation</span>
            <span>Reported balances</span>
          </div>
          {chartAllocation.length > 0 ? (
            <>
              <AllocationChart data={chartAllocation} money={money} />
              {allocationIncomplete && <p className="inline-notice">The chart shows only reported positive balances.</p>}
            </>
          ) : (
            <p className="inline-notice">No positive reported balances to chart.</p>
          )}
          <div className="allocation-list">
            {allocation.map((slice) => (
              <div key={slice.name}>
                <span>
                  <span className="status-dot" style={{ background: slice.color }} />
                  {slice.name}
                </span>
                <strong className="tabular">{displayMoney(slice.value)}</strong>
              </div>
            ))}
          </div>
        </article>
        <article className="data-panel account-panel">
          <div className="panel-heading">
            <span>Snapshot observed</span>
            <span>{formatDateTime(data.asOf)} UTC{remainingFreshness(data) <= 0 ? " · Stale" : ""}</span>
          </div>
          <dl className="invariant-list">
            <div>
              <dt>Account</dt>
              <dd>•••• {data.account.last4}</dd>
            </div>
            <div>
              <dt>Trading access</dt>
              <dd>{data.account.agenticAllowed ? "Enabled" : "Read only"}</dd>
            </div>
            <div>
              <dt>Account type</dt>
              <dd>{data.account.type ?? "—"}</dd>
            </div>
            <div>
              <dt>Connected to</dt>
              <dd>Robinhood</dd>
            </div>
          </dl>
        </article>
      </div>
      <article className="data-panel positions-panel">
        <div className="panel-heading">
          <span>Equity positions</span>
          <span>{data.positions.length} rows</span>
        </div>
        {data.partial && (
          <p className="inline-notice">Last price unavailable for {data.missingQuoteSymbols.join(", ")}.</p>
        )}
        <div className="table-scroll">
          <table className="financial-table">
            <thead>
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id}>
                  {group.headers.map((header) => (
                    <th key={header.id}>
                      <button onClick={header.column.getToggleSortingHandler()} type="button">
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {header.column.getIsSorted() === "asc" ? (
                          <ArrowUp size={11} />
                        ) : header.column.getIsSorted() === "desc" ? (
                          <ArrowDown size={11} />
                        ) : null}
                      </button>
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <tr key={row.id}>
                  {row.getAllCells().map((cell) => (
                    <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                  ))}
                </tr>
              ))}
              {table.getRowModel().rows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length}>No open equity positions.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </article>
      {selected && (
        <div className="two-column">
          <article className="data-panel">
            <div className="panel-heading">
              <span>{selected.symbol} detail</span>
              <button className="text-button" type="button" onClick={() => askAgentAbout(selected)}>
                <Bot size={14} />
                Ask agent about this position
              </button>
            </div>
            <dl className="invariant-list">
              <div>
                <dt>Last price</dt>
                <dd className="tabular">{displayMoney(selected.lastPrice)}</dd>
              </div>
              <div>
                <dt>Avg cost</dt>
                <dd className="tabular">{displayMoney(selected.averageBuyPrice)}</dd>
              </div>
              <div>
                <dt>Market value</dt>
                <dd className="tabular">{displayMoney(selected.marketValue)}</dd>
              </div>
              <div>
                <dt>Unrealized P&L</dt>
                <dd className={`tabular ${tone(selected.unrealizedPnl)}`}>{displayMoney(selected.unrealizedPnl)}</dd>
              </div>
              <div>
                <dt>Previous close</dt>
                <dd className="tabular">{displayMoney(selected.previousClose)}</dd>
              </div>
              <div>
                <dt>Vs. previous close</dt>
                <dd className={`tabular ${tone(selected.dayPnl)}`}>{displayMoney(selected.dayPnl)}</dd>
              </div>
              {selected.quoteAsOf ? (
                <div>
                  <dt>Quote as of</dt>
                  <dd>{formatDateTime(selected.quoteAsOf)} UTC</dd>
                </div>
              ) : null}
            </dl>
          </article>
          {chartData && chartData.points.length > 0 ? (
            <MarketChart
              key={selected.symbol}
              points={chartData.points}
              asOf={chartData.asOf}
              notice={chartError ?? (remainingFreshness(chartData) <= 0 ? "Chart observation is stale." : null)}
            />
          ) : (
            <div className="chart-frame">
              <div className="panel-heading"><span>Market chart</span></div>
              <p className="inline-notice" role="status">
                {chartError ?? (chart.isPending ? "Loading market chart…" : "No candles in this period.")}
              </p>
            </div>
          )}
        </div>
      )}
      {selected && (
        <article className="data-panel">
          <div className="panel-heading">
            <span>{selected.symbol} tax lots</span>
            <span>{taxLots ? `${taxLots.length} lots` : taxLotsQuery.isPending ? "Loading…" : "Unavailable"}</span>
          </div>
          {taxLotsError && <p className="inline-notice" role="status">{taxLotsError}</p>}
          <div className="table-scroll">
            <table className="financial-table">
              <thead>
                <tr>
                  <th>Acquired</th>
                  <th>Quantity</th>
                  <th>Cost / share</th>
                  <th>Disposed</th>
                </tr>
              </thead>
              <tbody>
                {(taxLots ?? []).map((lot) => (
                  <tr key={lot.id}>
                    <td>{lot.acquisition_date ? formatDate(lot.acquisition_date) : "—"}</td>
                    <td className="tabular">{lot.quantity ?? "—"}</td>
                    <td className="tabular">{displayMoney(lot.price ?? null)}</td>
                    <td>{lot.disposition_date ? formatDate(lot.disposition_date) : "Open"}</td>
                  </tr>
                ))}
                {taxLots?.length === 0 ? (
                  <tr>
                    <td colSpan={4}>No tax lots available for this position.</td>
                  </tr>
                ) : null}
                {taxLotsQuery.isPending ? (
                  <tr>
                    <td colSpan={4}>Loading tax lots…</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </article>
      )}
    </div>
  );
}
