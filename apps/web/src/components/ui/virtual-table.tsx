"use client";

import { flexRender, useTable, type ColumnDef, type RowData, type SortingState } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { tableFeaturesForSorting, type TableFeaturesForSorting } from "@/lib/table";
import { cn } from "@/lib/utils";

type VirtualTableProps<T extends RowData> = {
  columns: ColumnDef<TableFeaturesForSorting, T, unknown>[];
  data: T[];
  getRowId?: (row: T) => string;
  /** CSS grid-template-columns values, e.g. ["1.5fr", "1fr"]. Defaults to equal fractions. */
  columnWidths?: string[];
  estimatedRowHeight?: number;
  maxHeight?: number;
  empty?: ReactNode;
  loading?: boolean;
  className?: string;
  /** Optional row activation (selection navigations such as /stocks). */
  onRowClick?: (row: T) => void;
  /** Marks the currently selected row (combined with onRowClick). */
  selectedRowId?: string | null;
};

/**
 * Large-table renderer combining TanStack Table (columns, sorting) with TanStack
 * Virtual (windowed row rendering) — the spec's "Large tables: TanStack Table +
 * TanStack Virtual" pattern. Only visible rows are in the DOM, so history,
 * usage and audit tables stay smooth at hundreds to thousands of rows.
 *
 * This component is a deliberately contained React Compiler island:
 * `useVirtualizer` is currently reported as an incompatible library
 * (https://github.com/TanStack/virtual/issues) so the compiler skips this
 * leaf component. That is acceptable: virtualization prevents large amounts of
 * DOM/React work from existing at all, which the compiler cannot do.
 */
export function VirtualTable<T extends RowData>({
  columns,
  data,
  getRowId,
  columnWidths,
  estimatedRowHeight = 40,
  maxHeight = 480,
  empty,
  loading = false,
  className,
  onRowClick,
  selectedRowId,
}: VirtualTableProps<T>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const table = useTable({
    features: tableFeaturesForSorting,
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    ...(getRowId ? { getRowId } : {}),
  });

  const parentRef = useRef<HTMLDivElement | null>(null);
  const rows = table.getRowModel().rows;
  // eslint-disable-next-line react-hooks/incompatible-library -- useVirtualizer is a known TanStack Virtual compiler boundary; tracked upstream at https://github.com/TanStack/virtual/issues
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: 12,
  });

  if (loading) {
    return (
      <div className="virtual-table-loading" aria-busy="true" aria-label="Loading table data">
        <div className="virtual-table-loading-head" />
        {Array.from({ length: 6 }, (_, index) => (
          <div className="virtual-table-loading-row" key={index}>
            <span />
            <span />
            <span />
            <span />
          </div>
        ))}
      </div>
    );
  }
  if (rows.length === 0) {
    return <>{empty ?? <div className="text-muted-foreground py-6 text-center text-sm">No rows.</div>}</>;
  }

  const widths = columnWidths ?? columns.map(() => "1fr");
  const gridTemplateColumns = widths.join(" ");

  return (
    <div ref={parentRef} className={cn("virtual-table-shell overflow-auto rounded-xl border border-border/60 bg-card/45 shadow-[inset_0_1px_0_rgb(255_255_255/0.025)]", className)} style={{ maxHeight }}>
      <table className="w-full border-collapse text-sm" style={{ display: "grid" }}>
        <thead className="bg-card/95 sticky top-0 z-10 backdrop-blur-md">
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id} className="flex w-full" style={{ gridTemplateColumns }}>
              {headerGroup.headers.map((header) => (
                <th
                  key={header.id}
                  className="text-muted-foreground flex items-center gap-1 border-b border-border/55 px-3 py-2.5 text-left text-[0.68rem] font-semibold uppercase tracking-[0.035em]"
                  style={{ width: "100%" }}
                >
                  {header.column.getCanSort() ? (
                    <button
                      className="hover:text-foreground inline-flex items-center gap-1"
                      onClick={header.column.getToggleSortingHandler()}
                      type="button"
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      {header.column.getIsSorted() === "asc" ? (
                        <ArrowUpIcon className="size-3" />
                      ) : header.column.getIsSorted() === "desc" ? (
                        <ArrowDownIcon className="size-3" />
                      ) : null}
                    </button>
                  ) : (
                    flexRender(header.column.columnDef.header, header.getContext())
                  )}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index];
            if (!row) return null;
            return (
              <tr
                key={row.id}
                className={`hover:bg-white/[0.025] absolute left-0 flex w-full transition-colors ${
                  onRowClick ? "cursor-pointer" : ""
                } ${selectedRowId === row.id ? "bg-primary/[0.06]" : ""}`}
                style={{
                  transform: `translateY(${virtualRow.start}px)`,
                  height: virtualRow.size,
                  gridTemplateColumns,
                }}
                onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                onKeyDown={
                  onRowClick
                    ? (event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onRowClick(row.original);
                        }
                      }
                    : undefined
                }
                tabIndex={onRowClick ? 0 : undefined}
                role={onRowClick ? "button" : undefined}
                aria-selected={onRowClick ? selectedRowId === row.id : undefined}
              >
                {row.getAllCells().map((cell) => (
                  <td key={cell.id} className="flex items-center truncate border-b border-border/40 px-3 py-2.5" style={{ width: "100%" }}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
