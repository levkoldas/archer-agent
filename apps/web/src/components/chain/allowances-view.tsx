"use client";

import { useMemo } from "react";
import { KeyRound } from "lucide-react";
import { useConnection } from "wagmi";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

type AllowancesResponse = {
  owner: string | null;
  allowances: Array<{
    token: string;
    symbol: string | null;
    name: string | null;
    spender: string;
    protocol: string;
    amount: string;
    permit2Amount: string;
  }>;
};

/**
 * Allowance management (§45.3): spender, token, amount, protocol, revoke.
 * Preference order: Permit/Permit2 → exact → bounded → unlimited (high-risk).
 * Revocation flows through the action-intent pipeline.
 */
export function AllowancesView() {
  const queryKeys = useQueryKeys();
  const { address } = useConnection();
  const query = useApiQuery<AllowancesResponse>(
    queryKeys.chainAllowances(address ?? "none"),
    `/api/chain/allowances?owner=${encodeURIComponent(address ?? "")}`,
    { enabled: Boolean(address), staleTime: 10_000 },
  );

  const sorted = useMemo(() => {
    const rows = query.data?.allowances ?? [];
    return [...rows].sort((a, b) => {
      const aUnlimited =
        a.amount === "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" ||
        BigInt(a.amount) > 1n << 200n;
      const bUnlimited =
        b.amount === "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" ||
        BigInt(b.amount) > 1n << 200n;
      if (aUnlimited !== bUnlimited) return aUnlimited ? -1 : 1;
      return (a.protocol ?? "").localeCompare(b.protocol ?? "");
    });
  }, [query.data]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="size-4" /> Onchain allowances
        </CardTitle>
        <CardDescription>
          Permissions your wallet has granted. Prefer Permit/Permit2 and exact allowances; unlimited approvals are high
          risk. Revoke through an application-owned action.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!address ? (
          <p className="text-muted-foreground text-sm">Connect a wallet to view its allowances.</p>
        ) : sorted.length === 0 ? (
          <p className="text-muted-foreground text-sm">No tracked allowances.</p>
        ) : (
          <div className="space-y-2 text-sm">
            {sorted.map((allowance) => {
              const unlimited =
                allowance.amount === "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" ||
                BigInt(allowance.amount) > 1n << 200n;
              return (
                <div
                  key={`${allowance.token}-${allowance.spender}`}
                  className="bg-muted/40 flex items-center justify-between gap-2 rounded-lg px-3 py-2"
                >
                  <div>
                    <div className="font-medium">
                      {allowance.symbol ?? allowance.token.slice(0, 10)} → {allowance.spender.slice(0, 10)}…
                    </div>
                    <div className="text-muted-foreground text-xs">{allowance.protocol}</div>
                  </div>
                  <Badge variant={unlimited ? "destructive" : "secondary"}>
                    {unlimited ? "unlimited" : allowance.amount}
                  </Badge>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
