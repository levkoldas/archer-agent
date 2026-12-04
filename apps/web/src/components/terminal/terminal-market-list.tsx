"use client";

import { useDeferredValue, useState } from "react";
import { Search } from "lucide-react";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { TerminalUniverseResponse, TerminalUniverseToken } from "@/lib/terminal";
import { TerminalMarketRow, type TerminalMarketRowVariant } from "./terminal-market-row";
import { TerminalEmptyState, TerminalErrorState, TerminalLoadingState } from "./terminal-empty-state";

/**
 * Terminal market rail/list (§22, §65). Search matches name, symbol, RHJ UID
 * and canonical contract. Only verified RHJ assets can enter an executable
 * state; inactive assets remain searchable for history but trade controls are
 * disabled elsewhere. The bounded Stock Token universe fits one 250-row page;
 * searching re-queries the server-side filter instead of paging client-side.
 *
 * The picker is rendered through a portal, so all layout-critical styling is
 * local to this component rather than depending on `.workspace-shell` ancestry.
 */
export function TerminalMarketList({
  selectedUid,
  onSelect,
  variant = "rail",
}: {
  selectedUid: string | null;
  onSelect: (token: TerminalUniverseToken) => void;
  variant?: TerminalMarketRowVariant;
}) {
  const queryKeys = useQueryKeys();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query.trim());
  const [showAll, setShowAll] = useState(false);
  const picker = variant === "picker";

  const universe = useApiQuery<TerminalUniverseResponse>(
    [...queryKeys.terminalUniverse, deferredQuery],
    `/api/terminal/universe?limit=250${deferredQuery ? `&q=${encodeURIComponent(deferredQuery)}` : ""}`,
    { staleTime: 30_000 },
  );

  const rows = universe.data?.tokens ?? [];
  const visible = showAll ? rows : rows.slice(0, 100);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn("relative shrink-0", picker ? "mb-3" : "mb-2")}>
        <Search
          className={cn(
            "pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground",
            picker ? "left-3 size-4" : "left-2.5 size-3.5",
          )}
          aria-hidden
        />
        <input
          type="search"
          className={cn(
            "w-full border border-border/70 bg-background/70 text-foreground outline-none transition-[border-color,box-shadow,background-color] placeholder:text-muted-foreground/70 focus:border-border focus:bg-background focus:ring-2 focus:ring-ring/20",
            picker
              ? "h-10 rounded-xl pr-3 pl-10 text-sm"
              : "h-8 rounded-lg pr-2 pl-8 text-xs",
          )}
          placeholder="Search Stock Tokens"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search Stock Tokens by name, symbol, RHJ UID or contract"
        />
      </div>

      {picker && visible.length > 0 ? <PickerColumnHeader /> : null}

      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain",
          picker ? "-mx-1 px-1" : "space-y-1 pr-1",
        )}
        role="group"
        aria-label="Stock Token markets"
      >
        {universe.isPending ? (
          <div className="py-8">
            <TerminalLoadingState label="Loading markets…" />
          </div>
        ) : universe.isError ? (
          <div className="py-8">
            <TerminalErrorState error={universe.error} />
          </div>
        ) : visible.length === 0 ? (
          <div className="py-8">
            <TerminalEmptyState title="No Stock Tokens match this search." />
          </div>
        ) : (
          visible.map((token) => (
            <TerminalMarketRow
              key={token.tokenAddress}
              token={token}
              active={selectedUid !== null && token.uid === selectedUid}
              onSelect={onSelect}
              variant={variant}
            />
          ))
        )}
      </div>

      {!showAll && rows.length > 100 ? (
        <div className={cn("shrink-0 border-t border-border/40", picker ? "mt-2 pt-3" : "mt-2 pt-2")}>
          <button
            type="button"
            className="mx-auto block rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-white/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            onClick={() => setShowAll(true)}
          >
            Show all {rows.length} markets
          </button>
        </div>
      ) : null}
    </div>
  );
}

function PickerColumnHeader() {
  return (
    <div
      className="mb-1 hidden grid-cols-[minmax(0,1.6fr)_minmax(6.4rem,0.6fr)_minmax(6.4rem,0.6fr)_minmax(8.25rem,0.7fr)] gap-3 px-3 text-[0.62rem] font-medium tracking-wide text-muted-foreground uppercase sm:grid"
      aria-hidden
    >
      <span>Asset</span>
      <span className="text-right">RHJ reference</span>
      <span className="text-right">DEX / USDG</span>
      <span className="text-right">Market</span>
    </div>
  );
}
