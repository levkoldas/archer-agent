"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { apiErrorMessage, useQueryKeys, useApiQuery } from "@/lib/api";
import { useDebouncedValue } from "@/lib/hooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Combobox, ComboboxContent, ComboboxItem, ComboboxTrigger, ComboboxValue } from "@/components/ui/combobox";
import { StocksTable } from "@/components/stocks/stocks-table";
import { StockTokenDetail } from "@/components/stocks/stock-token-detail";
import {
  STOCK_HEALTH_FILTERS,
  matchesHealthFilter,
  type StockHealthFilterValue,
  type StocksOverviewResponse,
} from "@/lib/stocks";

function matchesSearch(row: { symbol: string; name: string }, query: string): boolean {
  if (!query) return true;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return row.symbol.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle);
}

/**
 * Stock Tokens workspace (§20, §24-§30). URL state (`symbol`) provides deep
 * links, refresh persistence and browser history. The virtualized overview
 * table shows the RHJ reference price + reference health + DEX market
 * columns; selecting a row renders the selected token's detail surface —
 * the RHJ reference card, the DEX market card and the embedded DEX Screener
 * chart — below the table at full content width (no desktop sidebar).
 */
export function StocksWorkspace() {
  const queryKeys = useQueryKeys();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const rawSymbol = searchParams.get("symbol");
  const symbol = rawSymbol && rawSymbol.length > 0 && rawSymbol.length <= 16 ? rawSymbol.toUpperCase() : null;

  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, 200);
  const [filter, setFilter] = useState<StockHealthFilterValue>("all");

  const overview = useApiQuery<StocksOverviewResponse>(queryKeys.stocksOverview, "/api/stocks", {
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const tokens = useMemo(() => overview.data?.tokens ?? [], [overview.data]);
  const filteredRows = useMemo(
    () =>
      tokens.filter(
        (token) => matchesHealthFilter(token.reference.health, filter) && matchesSearch(token, debouncedQuery),
      ),
    [tokens, filter, debouncedQuery],
  );
  const selectedRow = symbol ? tokens.find((token) => token.symbol === symbol) : undefined;
  const hasSelection = Boolean(symbol && selectedRow);
  const unavailable = overview.isError && overview.data === undefined;

  function updateUrl(nextSymbol: string | null) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextSymbol) params.set("symbol", nextSymbol);
    else params.delete("symbol");
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  return (
    <div className="stocks-workspace">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2" />
          <Input
            className="pl-10"
            placeholder="Search Stock Tokens…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search Stock Tokens"
          />
        </div>
        <Combobox value={filter} onValueChange={(value) => setFilter(value as StockHealthFilterValue)}>
          <ComboboxTrigger className="sm:w-44" aria-label="Filter by status">
            <ComboboxValue>
              {({ selectedValue }) =>
                STOCK_HEALTH_FILTERS.find((entry) => entry.value === selectedValue)?.label ?? "All tokens"
              }
            </ComboboxValue>
          </ComboboxTrigger>
          <ComboboxContent>
            {STOCK_HEALTH_FILTERS.map((entry) => (
              <ComboboxItem key={entry.value} value={entry.value} className="data-[selected]:text-primary">
                {entry.label}
              </ComboboxItem>
            ))}
          </ComboboxContent>
        </Combobox>
      </div>

      <div className="flex flex-col gap-6">
        <div className={`min-w-0 ${hasSelection ? "hidden lg:block" : ""}`}>
          <div className="text-muted-foreground mb-2 flex items-center justify-between px-1 text-xs">
            <span>
              {unavailable
                ? "Stock Tokens unavailable"
                : overview.data
                  ? `${filteredRows.length} of ${tokens.length} Stock Tokens`
                  : "Loading Stock Tokens…"}
            </span>
            <span className="hidden sm:inline">Select a row to view its market details and DEX chart below</span>
          </div>
          {unavailable ? (
            <div
              className="border-border/55 bg-card/45 flex min-h-64 flex-col items-center justify-center gap-3 rounded-xl border p-6 text-center"
              role="alert"
            >
              <p className="text-sm font-medium">Stock Tokens could not be loaded</p>
              <p className="text-muted-foreground max-w-sm text-xs">
                {apiErrorMessage(overview.error, "Stock Token data is temporarily unavailable. Try again shortly.")}
              </p>
              <Button type="button" variant="secondary" size="sm" onClick={() => void overview.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <StocksTable
              rows={filteredRows}
              selectedSymbol={symbol}
              onSelect={(nextSymbol) => updateUrl(nextSymbol)}
              loading={overview.isPending === true}
            />
          )}
          <p className="text-muted-foreground mt-2 px-1 text-[0.68rem] leading-relaxed">
            Reference price is the Robinhood RHJ midpoint × current multiplier. DEX columns describe the selected DEX
            Screener pair execution market — never the RHJ reference series.
          </p>
        </div>

        {hasSelection && symbol ? (
          <section className="min-w-0 scroll-mt-20 border-t border-border/55 pt-6">
            <StockTokenDetail symbol={symbol} row={selectedRow} onBack={() => updateUrl(null)} />
          </section>
        ) : null}
      </div>
    </div>
  );
}
