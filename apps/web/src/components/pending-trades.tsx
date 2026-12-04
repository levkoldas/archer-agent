"use client";

import { RefreshCw } from "lucide-react";
import { TradeApprovalCard } from "@/components/trade-confirmation-card";
import { apiErrorMessage, useApiQuery, useQueryKeys } from "@/lib/api";
import type { ApprovalDetails } from "@/lib/trade-approvals";

export function PendingTrades() {
  const queryKeys = useQueryKeys();
  const { data, isPending, isFetching, error, refetch } = useApiQuery<{ approvals: ApprovalDetails[] }>(
    queryKeys.pendingApprovals,
    "/api/approvals",
    { staleTime: 15_000 },
  );
  const rows = data?.approvals ?? [];

  return (
    <div className="approval-stack">
      <div className="list-toolbar">
        <span>{data ? `${rows.length} ready to review` : "Trade approvals"}</span>
        <button className="text-button" disabled={isFetching} onClick={() => void refetch()} type="button">
          <RefreshCw size={13} />
          Refresh
        </button>
      </div>
      {isPending && <p className="inline-notice">Loading trade approvals…</p>}
      {error && <p className="inline-notice" role="alert">{apiErrorMessage(error, "Unable to load trade approvals.")}</p>}
      {data && rows.length === 0 && (
        <div className="empty-panel compact">
          <strong>No pending trade approvals</strong>
          <p>Trades that need your confirmation will appear here before they are submitted.</p>
        </div>
      )}
      {rows.map((row) => <TradeApprovalCard details={row} key={row.id} />)}
    </div>
  );
}
