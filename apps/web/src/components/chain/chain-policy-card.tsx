"use client";

import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";

type ChainPolicy = {
  mode: "confirm_all" | "delegated_limited";
  mainnetEnabled: boolean;
  allowTransfers: boolean;
  allowSwaps: boolean;
  allowTokenApprovals: boolean;
  allowBridges: boolean;
  allowLiquidity: boolean;
  allowLending: boolean;
  allowBorrowing: boolean;
  allowPerpetuals: boolean;
  allowContractCalls: boolean;
  allowContractDeployment: boolean;
  maximumNativePerAction: string | null;
  maximumSlippageBps: number;
  maximumAllowance: string | null;
  unlimitedApprovalsAllowed: boolean;
  autonomousActionAllowlist: string[];
  stockTokenEligibilityRequired: boolean;
  perpetualEligibilityRequired: boolean;
  enforcedVersion: number;
};

type PolicyResponse = { policy: ChainPolicy };

/**
 * Chain policy card (§16, §45). Separate from brokerage trading controls.
 * Unknown contracts never become autonomously executable; delegated execution
 * requires the autonomous action allowlist.
 */
export function ChainPolicyCard() {
  const queryKeys = useQueryKeys();
  const query = useApiQuery<PolicyResponse>(queryKeys.chainPolicy, "/api/settings/chain-policy", {
    staleTime: 15_000,
  });
  const [draft, setDraft] = useState<ChainPolicy | null>(null);
  const [error, setError] = useState<string>();
  const [acknowledged, setAcknowledged] = useState(false);

  const saveMutation = useApiMutation<PolicyResponse, Record<string, unknown>>(
    "/api/settings/chain-policy",
    "POST",
    { invalidates: [queryKeys.chainPolicy] },
  );

  const policy = draft ?? query.data?.policy ?? null;
  if (!policy) {
    return (
      <Card>
        <CardContent className="text-muted-foreground py-6 text-sm">Loading chain policy…</CardContent>
      </Card>
    );
  }

  function toggle(field: string) {
    const base = query.data?.policy;
    if (!base) return;
    setDraft((current) => ({
      ...(current ?? base),
      [field]: !(current ?? base)[field as keyof ChainPolicy],
    }));
  }

  function save() {
    setError(undefined);
    const body = { ...policy, riskAcknowledged: acknowledged } as Record<string, unknown>;
    saveMutation.mutate(body, {
      onSuccess: () => {
        setDraft(null);
        setAcknowledged(false);
        void query.refetch();
      },
      onError: (saveError) => setError(apiErrorMessage(saveError)),
    });
  }

  const row = (label: string, field: string, description?: string) => (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div>
        <div className="text-sm">{label}</div>
        {description ? <div className="text-muted-foreground text-xs">{description}</div> : null}
      </div>
      <Switch checked={Boolean(policy[field as keyof ChainPolicy])} onCheckedChange={() => toggle(field)} />
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldAlert className="size-4" /> Robinhood Chain controls
        </CardTitle>
        <CardDescription>
          Independent of brokerage trading policy. Version {policy.enforcedVersion} · mode{" "}
          <Badge variant="secondary">{policy.mode.replaceAll("_", " ")}</Badge>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {row("Mainnet enabled", "mainnetEnabled", "Allow actions on chain 4663")}
        {row("Transfers", "allowTransfers")}
        {row("Swaps", "allowSwaps")}
        {row("Token approvals", "allowTokenApprovals")}
        {row("Bridges", "allowBridges")}
        {row("Liquidity", "allowLiquidity")}
        {row("Lending", "allowLending")}
        {row("Borrowing", "allowBorrowing")}
        {row("Perpetuals", "allowPerpetuals")}
        {row("Contract calls", "allowContractCalls")}
        {row("Contract deployment", "allowContractDeployment")}
        {row("Unlimited approvals", "unlimitedApprovalsAllowed", "High risk — requires acknowledgement")}

        <div className="flex items-center gap-3 border-t pt-3">
          <label className="text-sm">Max slippage (bps)</label>
          <Input
            className="w-28"
            type="number"
            min={0}
            max={10000}
            value={Number(policy.maximumSlippageBps)}
            onChange={(event) => {
              const base = query.data?.policy;
              if (!base) return;
              setDraft((current) => ({
                ...(current ?? base),
                maximumSlippageBps: Number(event.target.value),
              }));
            }}
          />
        </div>

        {(policy.mode === "delegated_limited" || policy.unlimitedApprovalsAllowed) && !draft ? (
          <p className="text-xs text-amber-400">Delegated authority or unlimited approvals are enabled.</p>
        ) : null}
        {draft && (draft["mode"] === "delegated_limited" || draft["unlimitedApprovalsAllowed"]) ? (
          <label className="flex items-center gap-2 text-xs text-amber-400">
            <Switch checked={acknowledged} onCheckedChange={setAcknowledged} />I understand delegated sessions and
            unlimited approvals carry material risk.
          </label>
        ) : null}

        {error ? <p className="text-destructive text-sm">{error}</p> : null}

        <div className="flex gap-2 border-t pt-3">
          <Button size="sm" onClick={save} disabled={saveMutation.isPending}>
            Save
          </Button>
          {draft ? (
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Discard
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
