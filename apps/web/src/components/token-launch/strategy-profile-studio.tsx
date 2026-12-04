"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAddress } from "viem";
import { AlertTriangle, Check, Loader2, Plus, Settings2, Trash2 } from "lucide-react";
import { tokenLaunchStrategyProfileViewSchema } from "@robinhood-agent/robinhood-chain/token-launch/schemas";
import { TransactionConfirmationCard } from "@/components/chain/transaction-confirmation-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiErrorMessage, apiFetch } from "@/lib/api";
import {
  shortTokenValue,
  tokenLaunchStrategyProfileListSchema,
  type TokenLaunchStrategyProfileView,
} from "@/lib/token-launch";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

type Contracts = {
  beneficiaryVault?: string | undefined;
  compoundingClaimRecipient?: string | undefined;
};

type EditableSplit = {
  id: string;
  recipient: string;
  nativeBps: string;
  tokenBps: string;
  useCallback: boolean;
};

function blankSplit(): EditableSplit {
  return { id: crypto.randomUUID(), recipient: "", nativeBps: "0", tokenBps: "0", useCallback: false };
}

function statusLabel(status: TokenLaunchStrategyProfileView["status"]): string {
  return ({
    fee_splitter_ready_to_confirm: "Confirm FeeSplitter",
    fee_splitter_pending: "FeeSplitter pending",
    ready_for_strategy: "Ready to deploy strategy",
    strategy_ready_to_confirm: "Confirm strategy",
    strategy_pending: "Strategy pending",
    ready: "Ready to launch",
    failed: "Needs attention",
  })[status];
}

export function StrategyProfileStudio({
  contracts,
  wallet,
  onUseStrategy,
}: {
  contracts?: Contracts | undefined;
  wallet?: string | undefined;
  onUseStrategy: (strategy: string) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("My fee strategy");
  const [initialTick, setInitialTick] = useState("198050");
  const [feeSplitterSalt, setFeeSplitterSalt] = useState("");
  const [strategySalt, setStrategySalt] = useState("");
  const [vaultMode, setVaultMode] = useState<"none" | "canonical" | "custom">("canonical");
  const [customVault, setCustomVault] = useState("");
  const [splits, setSplits] = useState<EditableSplit[]>([blankSplit()]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  function loadCanonicalPreset() {
    if (!contracts?.beneficiaryVault || !contracts.compoundingClaimRecipient) return;
    setVaultMode("canonical");
    setSplits([
      {
        id: crypto.randomUUID(),
        recipient: contracts.beneficiaryVault,
        nativeBps: "4000",
        tokenBps: "0",
        useCallback: true,
      },
      {
        id: crypto.randomUUID(),
        recipient: contracts.compoundingClaimRecipient,
        nativeBps: "6000",
        tokenBps: "10000",
        useCallback: true,
      },
    ]);
  }

  const list = useQuery({
    queryKey: ["token-launch-strategy-profiles"],
    queryFn: async ({ signal }) => tokenLaunchStrategyProfileListSchema.parse(
      await apiFetch("/api/token-launches/strategies", { signal }),
    ),
    enabled: open,
    staleTime: 5_000,
  });
  const selected = useQuery({
    queryKey: ["token-launch-strategy-profile", selectedId],
    enabled: Boolean(selectedId),
    queryFn: async ({ signal }) => tokenLaunchStrategyProfileViewSchema.parse(
      await apiFetch(`/api/token-launches/strategies/${selectedId}`, { signal }),
    ),
    refetchInterval: (query) => query.state.data?.status === "ready" || query.state.data?.status === "failed" ? false : 4_000,
  });
  const profile = selected.data ?? list.data?.profiles.find((item) => item.id === selectedId) ?? null;

  const create = useMutation({
    mutationFn: async () => {
      const beneficiaryVault = vaultMode === "none"
        ? ZERO_ADDRESS
        : vaultMode === "canonical" ? contracts?.beneficiaryVault ?? "" : customVault;
      if (!isAddress(beneficiaryVault)) throw new Error("Enter a valid beneficiary-vault address");
      const parsedSplits = splits.map((split) => ({
        recipient: split.recipient,
        nativeBps: Number(split.nativeBps),
        tokenBps: Number(split.tokenBps),
        useCallback: split.useCallback,
      }));
      const requestId = crypto.randomUUID();
      return tokenLaunchStrategyProfileViewSchema.parse(await apiFetch("/api/token-launches/strategies", {
        method: "POST",
        headers: { "idempotency-key": requestId },
        body: JSON.stringify({
          label,
          initialTick: Number(initialTick),
          beneficiaryVault,
          feeSplits: parsedSplits,
          ...(feeSplitterSalt ? { feeSplitterSalt } : {}),
          ...(strategySalt ? { strategySalt } : {}),
        }),
      }));
    },
    onMutate: () => setLocalError(null),
    onSuccess: (result) => {
      setSelectedId(result.id);
      queryClient.setQueryData(["token-launch-strategy-profile", result.id], result);
      void queryClient.invalidateQueries({ queryKey: ["token-launch-strategy-profiles"] });
    },
    onError: (error) => setLocalError(apiErrorMessage(error, "The strategy profile could not be prepared.")),
  });

  const prepareStrategy = useMutation({
    mutationFn: async (profileId: string) => tokenLaunchStrategyProfileViewSchema.parse(
      await apiFetch(`/api/token-launches/strategies/${profileId}/prepare`, { method: "POST" }),
    ),
    onSuccess: (result) => {
      queryClient.setQueryData(["token-launch-strategy-profile", result.id], result);
      void queryClient.invalidateQueries({ queryKey: ["token-launch-strategy-profiles"] });
    },
  });

  const totals = useMemo(() => splits.reduce((value, split) => ({
    native: value.native + (Number(split.nativeBps) || 0),
    token: value.token + (Number(split.tokenBps) || 0),
  }), { native: 0, token: 0 }), [splits]);

  return (
    <Card className="border-primary/15">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base"><Settings2 className="size-4 text-primary" />Strategy studio</CardTitle>
            <CardDescription>Deploy an immutable upstream FeeSplitter and InstantLaunchStrategy with your own economics.</CardDescription>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen((value) => !value)}>{open ? "Close" : "Configure"}</Button>
        </div>
      </CardHeader>
      {open ? (
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Profile label" htmlFor="strategy-label"><Input id="strategy-label" value={label} onChange={(event) => setLabel(event.target.value)} /></Field>
            <Field label="Opening tick" htmlFor="strategy-tick" hint="int24 · divisible by 25"><Input id="strategy-tick" inputMode="numeric" value={initialTick} onChange={(event) => setInitialTick(event.target.value)} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="FeeSplitter CREATE2 salt" htmlFor="fee-splitter-salt" hint="optional bytes32">
              <Input id="fee-splitter-salt" className="font-mono" value={feeSplitterSalt} onChange={(event) => setFeeSplitterSalt(event.target.value)} placeholder="0x + 64 hex characters" spellCheck={false} />
            </Field>
            <Field label="Strategy CREATE2 salt" htmlFor="strategy-salt" hint="optional bytes32">
              <Input id="strategy-salt" className="font-mono" value={strategySalt} onChange={(event) => setStrategySalt(event.target.value)} placeholder="0x + 64 hex characters" spellCheck={false} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <Field label="Beneficiary vault" htmlFor="strategy-vault-mode">
              <select id="strategy-vault-mode" className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm" value={vaultMode} onChange={(event) => setVaultMode(event.target.value as typeof vaultMode)}>
                <option value="none">None (zero address)</option>
                <option value="canonical">Canonical NFT vault</option>
                <option value="custom">Custom compatible vault</option>
              </select>
            </Field>
            {vaultMode === "custom" ? <Field label="Custom vault address" htmlFor="strategy-custom-vault"><Input id="strategy-custom-vault" className="font-mono" value={customVault} onChange={(event) => setCustomVault(event.target.value)} placeholder="0x…" /></Field> : (
              <div className="rounded-lg border border-border/55 bg-muted/15 p-3 text-xs text-muted-foreground">
                {vaultMode === "none" ? "No beneficiary registration occurs." : `Canonical vault: ${shortTokenValue(contracts?.beneficiaryVault)}`}
              </div>
            )}
          </div>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><div className="text-sm font-medium">FeeSplitter recipients</div><div className="text-xs text-muted-foreground">Each fee side must independently total exactly 10,000 bps.</div></div>
              <div className="flex gap-2"><Badge variant={totals.native === 10_000 ? "secondary" : "destructive"}>Native {totals.native}/10,000</Badge><Badge variant={totals.token === 10_000 ? "secondary" : "destructive"}>Token {totals.token}/10,000</Badge></div>
            </div>
            {splits.map((split, index) => (
              <div key={split.id} className="grid gap-3 rounded-xl border border-border/55 bg-muted/10 p-3 lg:grid-cols-[minmax(13rem,1fr)_8rem_8rem_auto_auto] lg:items-end">
                <Field label={`Recipient ${index + 1}`} htmlFor={`split-recipient-${split.id}`}><Input id={`split-recipient-${split.id}`} className="font-mono" value={split.recipient} onChange={(event) => setSplits((items) => items.map((item) => item.id === split.id ? { ...item, recipient: event.target.value } : item))} placeholder="0x…" /></Field>
                <Field label="Native bps" htmlFor={`split-native-${split.id}`}><Input id={`split-native-${split.id}`} inputMode="numeric" value={split.nativeBps} onChange={(event) => setSplits((items) => items.map((item) => item.id === split.id ? { ...item, nativeBps: event.target.value } : item))} /></Field>
                <Field label="Token bps" htmlFor={`split-token-${split.id}`}><Input id={`split-token-${split.id}`} inputMode="numeric" value={split.tokenBps} onChange={(event) => setSplits((items) => items.map((item) => item.id === split.id ? { ...item, tokenBps: event.target.value } : item))} /></Field>
                <label className="flex h-9 items-center gap-2 text-xs"><input type="checkbox" checked={split.useCallback} onChange={(event) => setSplits((items) => items.map((item) => item.id === split.id ? { ...item, useCallback: event.target.checked } : item))} />Callback</label>
                <Button type="button" size="icon" variant="ghost" aria-label={`Remove recipient ${index + 1}`} disabled={splits.length === 1} onClick={() => setSplits((items) => items.filter((item) => item.id !== split.id))}><Trash2 className="size-4" /></Button>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setSplits((items) => [...items, blankSplit()])}><Plus className="size-3.5" />Add recipient</Button>
              <Button type="button" size="sm" variant="ghost" disabled={!contracts?.beneficiaryVault || !contracts.compoundingClaimRecipient} onClick={loadCanonicalPreset}>Load 40/0 preset</Button>
            </div>
          </div>
          <div className="flex gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-400" /><p>Callbacks require an already-deployed recipient contract. Splits, opening tick, and salts cannot change after deployment. Leave either salt blank to generate a fresh one. Two separate wallet confirmations are required.</p></div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" disabled={!wallet || create.isPending || totals.native !== 10_000 || totals.token !== 10_000} onClick={() => create.mutate()}>{create.isPending ? <Loader2 className="size-4 animate-spin" /> : null}Prepare FeeSplitter deployment</Button>
            {!wallet ? <span className="text-xs text-muted-foreground">Link and connect a Robinhood Chain wallet first.</span> : null}
          </div>
          {localError ? <p className="text-sm text-destructive" role="alert">{localError}</p> : null}

          {(list.data?.profiles.length ?? 0) > 0 ? (
            <div className="space-y-2 border-t border-border/50 pt-4">
              <div className="text-sm font-medium">Saved profiles</div>
              <div className="flex flex-wrap gap-2">
                {list.data?.profiles.map((item) => <Button key={item.id} type="button" size="sm" variant={item.id === selectedId ? "secondary" : "outline"} onClick={() => setSelectedId(item.id)}>{item.label}<Badge variant="outline" className="ml-1 text-[9px]">{statusLabel(item.status)}</Badge></Button>)}
              </div>
            </div>
          ) : null}

          {profile ? (
            <div className="space-y-4 rounded-xl border border-primary/20 bg-primary/5 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-medium">{profile.label}</div><div className="mt-1 font-mono text-xs text-muted-foreground">Strategy {shortTokenValue(profile.strategy)} · FeeSplitter {shortTokenValue(profile.feeSplitter)}</div><div className="mt-1 break-all font-mono text-[10px] text-muted-foreground">Strategy salt {profile.strategySalt}<br />FeeSplitter salt {profile.feeSplitterSalt}</div></div><Badge>{statusLabel(profile.status)}</Badge></div>
              {profile.error ? <p className="text-sm text-destructive" role="alert">{profile.error}</p> : null}
              {profile.status === "ready_for_strategy" ? <Button type="button" disabled={prepareStrategy.isPending} onClick={() => prepareStrategy.mutate(profile.id)}>{prepareStrategy.isPending ? <Loader2 className="size-4 animate-spin" /> : null}Prepare strategy deployment</Button> : null}
              {profile.status === "ready" ? <Button type="button" onClick={() => onUseStrategy(profile.strategy)}><Check className="size-4" />Use this strategy</Button> : null}
              {profile.currentIntentId ? <TransactionConfirmationCard intentId={profile.currentIntentId} onSubmitted={() => { window.setTimeout(() => void selected.refetch(), 1500); }} /> : null}
            </div>
          ) : null}
          {list.isLoading ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading profiles…</div> : null}
          {list.error ? <p className="text-sm text-destructive" role="alert">{apiErrorMessage(list.error, "Strategy profiles are unavailable.")}</p> : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode }) {
  return <div className="space-y-2"><div className="flex items-center justify-between gap-3"><Label htmlFor={htmlFor}>{label}</Label>{hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}</div>{children}</div>;
}
