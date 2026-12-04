"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Braces, Loader2, ShieldAlert } from "lucide-react";
import { tokenLaunchComposerInputSchema } from "@robinhood-agent/robinhood-chain/token-launch/schemas";
import { z } from "zod";
import { TransactionConfirmationCard } from "@/components/chain/transaction-confirmation-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiErrorMessage, apiFetch } from "@/lib/api";

const responseSchema = z.object({
  intentId: z.string().uuid(),
  status: z.string(),
  digest: z.string().nullable(),
  launcher: z.string(),
  valueWei: z.string(),
  callCount: z.number().int(),
});

const EXAMPLE = `[
  {
    "kind": "distribute_token",
    "token": "0x...",
    "strategy": "0x...",
    "amountRaw": "1000000000000000000",
    "configData": "0x",
    "salt": "0x0000000000000000000000000000000000000000000000000000000000000000"
  }
]`;

export function LiquidityLauncherComposer({ defaultLauncher }: { defaultLauncher?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const [launcher, setLauncher] = useState<string | null>(null);
  const [valueWei, setValueWei] = useState("0");
  const [callsJson, setCallsJson] = useState("[]");
  const [acknowledged, setAcknowledged] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const prepare = useMutation({
    mutationFn: async () => {
      let calls: unknown;
      try {
        calls = JSON.parse(callsJson);
      } catch {
        throw new Error("Calls must be valid JSON");
      }
      const clientRequestId = crypto.randomUUID();
      const input = tokenLaunchComposerInputSchema.parse({
        clientRequestId,
        launcher: launcher ?? defaultLauncher ?? "",
        valueWei,
        calls,
        acknowledgeUnverifiedTargets: acknowledged,
      });
      return responseSchema.parse(await apiFetch("/api/token-launches/composer", {
        method: "POST",
        headers: { "idempotency-key": clientRequestId },
        body: JSON.stringify({
          launcher: input.launcher,
          valueWei: input.valueWei,
          calls: input.calls,
          acknowledgeUnverifiedTargets: true,
        }),
      }));
    },
    onMutate: () => setLocalError(null),
    onError: (error) => setLocalError(apiErrorMessage(error, "The protocol multicall could not be prepared.")),
  });

  return (
    <Card className="border-amber-500/15">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base"><Braces className="size-4 text-amber-400" />Advanced LiquidityLauncher composer</CardTitle>
            <CardDescription>Use any launcher, strategy, factory, amounts, salts, config bytes, or native-value distribution.</CardDescription>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen((value) => !value)}>{open ? "Close" : "Open composer"}</Button>
        </div>
      </CardHeader>
      {open ? (
        <CardContent className="space-y-4">
          <div className="flex gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-muted-foreground"><ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-400" /><p>This escape hatch intentionally accepts unverified contracts and opaque strategy calldata. Archer canonicalizes and simulates the exact multicall, then your wallet must explicitly confirm it. Simulation is not a security audit.</p></div>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <Field label="LiquidityLauncher address" htmlFor="composer-launcher"><Input id="composer-launcher" className="font-mono" value={launcher ?? defaultLauncher ?? ""} onChange={(event) => setLauncher(event.target.value)} placeholder="0x…" /></Field>
            <Field label="Transaction value (wei)" htmlFor="composer-value"><Input id="composer-value" className="font-mono" inputMode="numeric" value={valueWei} onChange={(event) => setValueWei(event.target.value)} /></Field>
          </div>
          <Field label="Ordered nested calls (JSON)" htmlFor="composer-calls" hint="create · deposit · token/native distribute · raw">
            <Textarea id="composer-calls" className="min-h-64 font-mono text-xs" value={callsJson} onChange={(event) => setCallsJson(event.target.value)} placeholder={EXAMPLE} spellCheck={false} />
          </Field>
          <details className="rounded-lg border border-border/55 bg-muted/10 p-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">Accepted call shapes</summary>
            <ul className="mt-3 list-disc space-y-1 pl-5 font-mono">
              <li>create_token: factory, name, symbol, decimals, initialSupplyRaw, recipient, tokenData</li>
              <li>deposit_token: token, amountRaw</li>
              <li>distribute_token: token, strategy, amountRaw, configData, salt</li>
              <li>distribute_native: strategy, configData, salt, nativeAmountWei</li>
              <li>raw_call: data, label</li>
            </ul>
            <Button className="mt-3" type="button" size="sm" variant="outline" onClick={() => setCallsJson(EXAMPLE)}>Load example</Button>
          </details>
          <label className="flex items-start gap-3 rounded-lg border border-border/60 p-3 text-sm"><input className="mt-1 size-4 accent-primary" type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} /><span><span className="font-medium">I selected and reviewed these contracts and bytes.</span><span className="mt-1 block text-xs text-muted-foreground">Targets may be unaudited or malicious, and protocol behavior is determined entirely by their code.</span></span></label>
          <Button type="button" disabled={!acknowledged || prepare.isPending} onClick={() => prepare.mutate()}>{prepare.isPending ? <Loader2 className="size-4 animate-spin" /> : null}Simulate exact multicall</Button>
          {localError ? <p className="text-sm text-destructive" role="alert">{localError}</p> : null}
          {prepare.data ? <TransactionConfirmationCard intentId={prepare.data.intentId} /> : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode }) {
  return <div className="space-y-2"><div className="flex items-center justify-between gap-3"><Label htmlFor={htmlFor}>{label}</Label>{hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}</div>{children}</div>;
}
