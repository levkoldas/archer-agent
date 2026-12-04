"use client";

import { Check, Coins } from "lucide-react";
import Link from "next/link";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import type { ArcherStatusResponse } from "@/lib/archer-token";
import { formatArcherBalance } from "@/lib/archer-token";

export function ArcherStatusPill() {
  const queryKeys = useQueryKeys();
  const status = useApiQuery<ArcherStatusResponse>(queryKeys.archerStatus, "/api/token/archer/status", {
    staleTime: 30_000,
  });

  if (status.isLoading) {
    return <span className="archer-status-pill archer-status-pill-loading">Checking $ARCHER…</span>;
  }

  if (status.isError || !status.data) return null;

  if (status.data.isHolder) {
    const formatted = formatArcherBalance(status.data.balance);
    return (
      <span className="archer-status-pill archer-status-pill-holder" title={formatted ? `${formatted} $ARCHER` : undefined}>
        <Check aria-hidden size={14} />
        $ARCHER Holder
      </span>
    );
  }

  if (!status.data.wallet) {
    return (
      <Link className="archer-status-pill archer-status-pill-verify" href="/settings#wallet-sign-in" prefetch={false}>
        <Coins aria-hidden size={14} />
        Verify $ARCHER
      </Link>
    );
  }

  return (
    <Link className="archer-status-pill archer-status-pill-member" href="/settings#wallet-sign-in" prefetch={false}>
      <Coins aria-hidden size={14} />
      Get $ARCHER benefits
    </Link>
  );
}
