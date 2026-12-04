"use client";

import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw, Undo2 } from "lucide-react";
import { apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";
import { formatDateTime } from "@/lib/datetime";
import type { TableFeaturesForSorting } from "@/lib/table";
import { VirtualTable } from "@/components/ui/virtual-table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Activity = {
  id: string;
  symbol: string;
  assetClass: string;
  side: string;
  quantity: string | null;
  notionalUsd: string | null;
  orderType: string;
  limitPrice: string | null;
  status: string;
  source: string;
  robinhoodOrderId: string | null;
  previewedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type OrdersResponse = { filter: string; orders: Activity[] };

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const POSITIVE = new Set(["completed", "filled"]);
const NEGATIVE = new Set(["failed", "rejected", "expired", "approval_denied", "policy_denied"]);
const WARN = new Set(["awaiting_approval", "submission_unknown", "reconciliation_required"]);
const CANCELLABLE = new Set(["submitted", "executing", "reconciliation_required", "submission_unknown"]);
const statusTone = (status: string) =>
  POSITIVE.has(status) ? "positive" : NEGATIVE.has(status) ? "negative" : WARN.has(status) ? "warn" : "";
const cancellable = (status: string) => CANCELLABLE.has(status);

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    awaiting_approval: "Awaiting approval",
    approved: "Approved",
    submitted: "Submitted",
    executing: "In progress",
    completed: "Completed",
    filled: "Filled",
    cancelled: "Cancelled",
    rejected: "Rejected",
    approval_denied: "Rejected",
    policy_denied: "Blocked by trading controls",
    expired: "Expired",
    submission_unknown: "Confirming status",
    reconciliation_required: "Confirming status",
    failed: "Failed",
  };
  return labels[status] ?? "In progress";
}

function sourceLabel(source: string): string {
  const labels: Record<string, string> = { chat: "Agent", automation: "Automation", direct_ui: "Orders", user: "You", policy: "Trading controls" };
  return labels[source] ?? "Archer Agent";
}

export function OrderActivity() {
  const queryKeys = useQueryKeys();
  const [filter, setFilter] = useState<"open" | "recent" | "history">("recent");

  const { data, isPending, refetch } = useApiQuery<OrdersResponse>(
    queryKeys.orders(filter),
    `/api/orders?filter=${filter}`,
    {
      staleTime: 30_000,
    },
  );
  const rows = data?.orders ?? [];

  const cancelMutation = useApiMutation<
    { cancelIntentId?: string; error?: string },
    { orderId: string; assetClass: string; symbol: string }
  >((variables) => `/api/orders/${encodeURIComponent(variables.orderId)}/cancel-intent`, "POST", {
    invalidates: [
      queryKeys.orders("open"),
      queryKeys.orders("recent"),
      queryKeys.orders("history"),
      queryKeys.pendingApprovals,
      queryKeys.context,
      queryKeys.notifications,
    ],
  });

  // Cells are pure except the cancel action, which closes over the mutation's
  // stable `mutate`; memoize so the column defs are not rebuilt every render.
  const columns = useMemo<ColumnDef<TableFeaturesForSorting, Activity, unknown>[]>(
    () => [
      {
        accessorKey: "createdAt",
        header: "Created",
        cell: ({ row }) => <span className="tabular whitespace-nowrap">{formatDateTime(row.original.createdAt)}</span>,
      },
      {
        id: "intent",
        header: "Order",
        cell: ({ row }) => (
          <div className="flex flex-col">
            <strong>
              {row.original.side.toUpperCase()} {row.original.symbol}
            </strong>
            <span className="text-muted-foreground text-xs">{row.original.assetClass}</span>
          </div>
        ),
      },
      {
        id: "size",
        header: "Size",
        cell: ({ row }) => (
          <span className="tabular">
            {row.original.quantity
              ? `${row.original.quantity} units`
              : row.original.notionalUsd
                ? money.format(Number(row.original.notionalUsd))
                : "—"}
          </span>
        ),
      },
      {
        id: "order",
        header: "Order",
        cell: ({ row }) => (
          <span>
            {row.original.orderType}
            {row.original.limitPrice ? ` @ ${money.format(Number(row.original.limitPrice))}` : ""}
          </span>
        ),
      },
      {
        id: "status",
        header: "Status",
        cell: ({ row }) => (
          <span className={`status-chip ${statusTone(row.original.status)}`}>
            {statusLabel(row.original.status)}
          </span>
        ),
      },
      { accessorKey: "source", header: "Source", cell: ({ row }) => sourceLabel(row.original.source) },
      {
        id: "orderId",
        header: "Order ID",
        cell: ({ row }) =>
          row.original.robinhoodOrderId ? (
            <span className="hash-chip">{row.original.robinhoodOrderId.slice(0, 12)}…</span>
          ) : (
            "—"
          ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) =>
          cancellable(row.original.status) ? (
            <button
              className="text-button"
              type="button"
              onClick={() => {
                if (
                  !window.confirm(
                    `Request cancellation for ${row.original.side.toUpperCase()} ${row.original.symbol}? You will review and approve the cancellation before it is sent to Robinhood.`,
                  )
                )
                  return;
                cancelMutation.mutate({
                  orderId: row.original.robinhoodOrderId ?? row.original.id,
                  assetClass: row.original.assetClass,
                  symbol: row.original.symbol,
                });
              }}
            >
              <Undo2 size={13} />
              Cancel
            </button>
          ) : null,
      },
    ],
    [cancelMutation],
  );

  return (
    <article className="data-panel positions-panel">
      <div className="list-toolbar">
        <span>Order activity</span>
        <div className="panel-actions">
          <Tabs value={filter} onValueChange={(value: "open" | "recent" | "history") => setFilter(value)}>
            <TabsList aria-label="Order activity filter">
              <TabsTrigger value="recent">recent</TabsTrigger>
              <TabsTrigger value="open">open</TabsTrigger>
              <TabsTrigger value="history">history</TabsTrigger>
            </TabsList>
          </Tabs>
          <button className="text-button" onClick={() => void refetch()} type="button">
            <RefreshCw size={13} />
            Refresh
          </button>
        </div>
      </div>
      {cancelMutation.isError && <p className="inline-notice">{apiErrorMessage(cancelMutation.error, "Unable to request cancellation.")}</p>}
      {cancelMutation.isSuccess && (
        <p className="inline-notice">Cancellation requested. Review and approve it before it is sent to Robinhood.</p>
      )}
      <VirtualTable<Activity>
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        columnWidths={["1.4fr", "1.2fr", "1fr", "1.1fr", "1fr", "0.7fr", "0.9fr", "0.9fr"]}
        estimatedRowHeight={44}
        maxHeight={520}
        loading={isPending}
        empty={<div className="text-muted-foreground py-6 text-center text-sm">No orders yet.</div>}
      />
    </article>
  );
}
