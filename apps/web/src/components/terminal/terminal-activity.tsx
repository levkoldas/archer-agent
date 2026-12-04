"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Clock3, Loader2 } from "lucide-react";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import type { TerminalActivityResponse } from "@/lib/terminal";
import { TerminalEmptyState, TerminalErrorState } from "./terminal-empty-state";
import { relativeTime } from "@robinhood-agent/shared";

/**
 * Terminal activity (§71). Reads the existing chain-action source of truth
 * (`originSurface=terminal`), grouping prerequisite approvals and the final
 * swap into one customer flow by flowId. No duplicate Terminal ledger.
 */
export function TerminalActivity({ refreshKey }: { refreshKey: number }) {
  const queryKeys = useQueryKeys();
  const [visible, setVisible] = useState(true);
  const activity = useApiQuery<TerminalActivityResponse>(
    [...queryKeys.terminalActivity, refreshKey],
    "/api/terminal/activity",
    {
      staleTime: 10_000,
      // Poll only while pending actions exist and the page is visible (§67).
      refetchInterval: (query) => {
        if (!visible) return false;
        const items = (query.state.data?.items ?? []) as Array<{ finalStatus?: string }>;
        const hasPending = items.some(
          (item) =>
            item.finalStatus === "pending" || item.finalStatus === "confirming" || item.finalStatus === "reconciling",
        );
        return hasPending ? 8_000 : false;
      },
    },
  );

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  if (activity.isPending) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading activity…
      </div>
    );
  }
  if (activity.isError) {
    return <TerminalErrorState error={activity.error} />;
  }
  if (activity.data.items.length === 0) {
    return (
      <TerminalEmptyState title="No Terminal activity yet" detail="Trades you make here will appear in this panel." />
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {activity.data.items.map((item) => (
        <div key={item.flowId} className="rounded-xl border border-border/55 bg-card/45 p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-sm font-semibold">
              {item.side === "buy" ? "Buy" : "Sell"} {item.symbol}
            </span>
            <span className="flex items-center gap-1 text-[0.68rem] text-muted-foreground">
              {item.finalStatus === "finalized" ? (
                <CheckCircle2 className="size-3 text-[#45e884]" aria-hidden />
              ) : item.finalStatus === "confirming" || item.finalStatus === "reconciling" ? (
                <Loader2 className="size-3 animate-spin" aria-hidden />
              ) : (
                <Clock3 className="size-3" aria-hidden />
              )}
              {relativeTime(item.updatedAt)}
            </span>
          </div>
          <ul className="flex flex-col gap-1 text-xs">
            {item.actions.map((action) => (
              <li key={action.intentId} className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {action.actionClass === "token_approval" ? "Allowance approval" : "Swap"} ·{" "}
                  {action.quoteProvider ?? action.kind}
                </span>
                <span className="flex items-center gap-1.5">
                  {action.txHash ? (
                    <span className="font-mono text-[0.68rem]">{action.txHash.slice(0, 10)}…</span>
                  ) : null}
                  <StatusPill status={action.status} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const label =
    status === "finalized"
      ? "Confirmed"
      : status === "submitted" || status === "soft_confirmed" || status === "posted_to_l1"
        ? "Confirming"
        : status === "awaiting_approval" || status === "approved"
          ? "Pending"
          : status === "reverted" || status === "failed" || status === "cancelled" || status === "expired"
            ? "Failed"
            : status === "reconciliation_required" || status === "unknown"
              ? "Reconciling"
              : status.replaceAll("_", " ");
  const tone =
    status === "finalized"
      ? "text-[#45e884] bg-[#45e884]/10"
      : [
            "submitted",
            "soft_confirmed",
            "posted_to_l1",
            "awaiting_approval",
            "approved",
            "reconciliation_required",
            "unknown",
          ].includes(status)
        ? "text-amber-300 bg-amber-500/10"
        : "text-muted-foreground bg-secondary/60";
  return <span className={`rounded-full px-1.5 py-0.5 text-[0.62rem] ${tone}`}>{label}</span>;
}
