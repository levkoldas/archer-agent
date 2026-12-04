"use client";

import { useMemo, useState } from "react";
import { Activity, ExternalLink } from "lucide-react";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ROBINHOOD_CHAIN } from "@/lib/browser-wallets";

type ChainActivityResponse = {
  actions: Array<{
    id: string;
    kind: string;
    status: string;
    txHash: string | null;
    createdAt: string;
  }>;
};

const STATUS_COLOR: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  awaiting_approval: "default",
  approved: "default",
  submitted: "secondary",
  soft_confirmed: "secondary",
  posted_to_l1: "secondary",
  finalized: "outline",
  reverted: "destructive",
  failed: "destructive",
};

/**
 * Onchain activity (§39.6): approval pending → wallet signature requested →
 * submitted → soft confirmed → posted to Ethereum → finalized / failed.
 * Includes Blockscout links.
 */
export function ChainActivity() {
  const queryKeys = useQueryKeys();
  const query = useApiQuery<ChainActivityResponse>(queryKeys.chainActions, "/api/chain/actions", {
    staleTime: 10_000,
    refetchInterval: 15_000,
  });
  const explorer = ROBINHOOD_CHAIN.explorer;
  const [filter, setFilter] = useState<"all" | "pending" | "done">("all");

  const actions = useMemo(() => {
    const rows = query.data?.actions ?? [];
    if (filter === "pending")
      return rows.filter((row) =>
        ["awaiting_approval", "approved", "submitted", "soft_confirmed"].includes(row.status),
      );
    if (filter === "done")
      return rows.filter((row) =>
        ["finalized", "reverted", "failed", "expired", "cancelled", "posted_to_l1"].includes(row.status),
      );
    return rows;
  }, [query.data, filter]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Activity className="size-4" /> Robinhood Chain activity
        </CardTitle>
        <CardDescription>Independent of brokerage order activity.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex gap-2">
          {(["all", "pending", "done"] as const).map((value) => (
            <Badge
              key={value}
              variant={filter === value ? "default" : "secondary"}
              className="cursor-pointer"
              onClick={() => setFilter(value)}
            >
              {value}
            </Badge>
          ))}
        </div>
        {actions.length === 0 ? (
          <p className="text-muted-foreground text-sm">No chain actions yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {actions.slice(0, 30).map((action) => (
              <li key={action.id} className="bg-muted/40 flex items-center justify-between gap-2 rounded-lg px-3 py-2">
                <div>
                  <div className="font-medium capitalize">{action.kind.replaceAll("_", " ")}</div>
                  <div className="text-muted-foreground text-xs">{new Date(action.createdAt).toLocaleString()}</div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={STATUS_COLOR[action.status] ?? "secondary"}>
                    {action.status.replaceAll("_", " ")}
                  </Badge>
                  {action.txHash ? (
                    <a
                      href={`${explorer}/tx/${action.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <ExternalLink className="size-3.5" />
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}


