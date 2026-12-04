"use client";

import { useState } from "react";
import {
  Drawer,
  DrawerCloseButton,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxItem, ComboboxTrigger, ComboboxValue } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { apiErrorMessage, useApiMutation, useQueryKeys } from "@/lib/api";
import type { AutomationView } from "@/lib/automation-public-view";

type Edit = { name?: string; naturalLanguage?: string; definition?: NonNullable<AutomationView["definition"]> };

export function AutomationEditDrawer({ automation, onOpenChange }: {
  automation: AutomationView;
  onOpenChange: (open: boolean) => void;
}) {
  const queryKeys = useQueryKeys();
  const behaviorEditable = ["active", "paused", "error"].includes(automation.status);
  const [mode, setMode] = useState<"structured" | "natural">(automation.definition ? "structured" : "natural");
  const [definition, setDefinition] = useState(automation.definition);
  const [name, setName] = useState(automation.name);
  const [naturalLanguage, setNaturalLanguage] = useState("");
  const [message, setMessage] = useState<string>();
  const save = useApiMutation<{ automation: AutomationView }, Edit>(`/api/automations/${automation.id}`, "PATCH", {
    invalidates: [queryKeys.automations],
    onSuccess: () => onOpenChange(false),
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to update this automation.")),
  });
  const schedule = definition && "schedule" in definition ? definition.schedule : null;
  const priceCondition = definition && "threshold" in definition ? definition : null;
  const cryptoQuote = priceCondition?.type === "price_condition" && priceCondition.action.assetClass === "crypto";

  function submit() {
    const edit: Edit = {};
    if (name.trim() !== automation.name) edit.name = name.trim();
    if (behaviorEditable && mode === "natural" && naturalLanguage.trim()) edit.naturalLanguage = naturalLanguage.trim();
    if (behaviorEditable && mode === "structured" && definition && definition !== automation.definition) edit.definition = definition;
    if (!edit.name && !edit.naturalLanguage && !edit.definition) return;
    setMessage(undefined);
    save.mutate(edit);
  }

  return (
    <Drawer open onOpenChange={onOpenChange}>
      <DrawerContent className="w-full sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-0 sm:max-w-md sm:rounded-l-xl sm:rounded-t-none">
        <DrawerCloseButton />
        <DrawerHeader>
          <DrawerTitle>Edit automation</DrawerTitle>
          <DrawerDescription>
            {behaviorEditable ? "Field edits keep the existing order or chain action and do not resume a paused automation." : "Renaming this automation will not restart it."}
          </DrawerDescription>
        </DrawerHeader>
        {behaviorEditable && (
          <div className="flex gap-2 px-4">
            <Button variant={mode === "structured" ? "default" : "outline"} size="sm" type="button" onClick={() => setMode("structured")}>
              Fields
            </Button>
            <Button variant={mode === "natural" ? "default" : "outline"} size="sm" type="button" onClick={() => setMode("natural")}>
              Replace with a brokerage request
            </Button>
          </div>
        )}
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
            <div className="space-y-1">
              <Label htmlFor="automation-edit-name">Name</Label>
              <Input id="automation-edit-name" value={name} required maxLength={160} onChange={(event) => setName(event.target.value)} />
            </div>
            {behaviorEditable && mode === "natural" && (
              <div className="space-y-1">
                <Label htmlFor="automation-edit-nl">Describe the new brokerage order and its trigger</Label>
                <Textarea id="automation-edit-nl" value={naturalLanguage} maxLength={4000} onChange={(event) => setNaturalLanguage(event.target.value)}
                  placeholder="Sell 2 shares of TSLA at market when the price is at or below $280, once." />
              </div>
            )}
            {behaviorEditable && mode === "structured" && definition && "schedule" in definition && schedule && (
              schedule.kind === "cron" ? (
                <>
                  <div className="space-y-1">
                    <Label htmlFor="automation-edit-cron">Cron expression</Label>
                    <Input id="automation-edit-cron" required value={schedule.pattern}
                      onChange={(event) => setDefinition({ ...definition, schedule: { ...schedule, pattern: event.target.value } })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="automation-edit-time-zone">Time zone</Label>
                    <Input id="automation-edit-time-zone" required value={schedule.timezone}
                      onChange={(event) => setDefinition({ ...definition, schedule: { ...schedule, timezone: event.target.value } })} />
                  </div>
                </>
              ) : (
                <div className="space-y-1">
                  <Label htmlFor="automation-edit-interval">Repeat every (seconds)</Label>
                  <Input id="automation-edit-interval" type="number" required min={60} max={86400} step={0.001} value={schedule.every / 1000 || ""}
                    onChange={(event) => setDefinition({ ...definition, schedule: { ...schedule, every: Math.round(Number(event.target.value) * 1000) } })} />
                </div>
              )
            )}
            {behaviorEditable && mode === "structured" && priceCondition && (
              <>
                <div className="space-y-1">
                  <Label htmlFor="automation-edit-symbol">{cryptoQuote ? "Crypto pair ID" : "Price symbol"}</Label>
                  <Input id="automation-edit-symbol" value={priceCondition.symbol} required readOnly={cryptoQuote}
                    onChange={(event) => setDefinition({ ...priceCondition, symbol: event.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label>Trigger</Label>
                    <Combobox value={priceCondition.comparator} onValueChange={(comparator) => {
                      if (comparator === "lte" || comparator === "gte") setDefinition({ ...priceCondition, comparator });
                    }}>
                      <ComboboxTrigger aria-label="Trigger comparison"><ComboboxValue /></ComboboxTrigger>
                      <ComboboxContent>
                        <ComboboxItem value="lte">at or below (≤)</ComboboxItem>
                        <ComboboxItem value="gte">at or above (≥)</ComboboxItem>
                      </ComboboxContent>
                    </Combobox>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="automation-edit-threshold">Threshold price</Label>
                    <Input id="automation-edit-threshold" inputMode="decimal" required value={priceCondition.threshold}
                      onChange={(event) => setDefinition({ ...priceCondition, threshold: event.target.value })} />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="automation-edit-check-interval">Check every (seconds)</Label>
                  <Input id="automation-edit-check-interval" type="number" required min={60} max={86400} value={priceCondition.evaluationIntervalSeconds || ""}
                    onChange={(event) => setDefinition({ ...priceCondition, evaluationIntervalSeconds: Number(event.target.value) })} />
                </div>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>Run once, then complete</span>
                  <Switch checked={priceCondition.oneShot} onCheckedChange={(oneShot) => setDefinition({ ...priceCondition, oneShot })} />
                </label>
              </>
            )}
            {message && <p role="alert" className="text-destructive text-sm">{message}</p>}
          </div>
          <DrawerFooter>
            <Button type="submit" disabled={save.isPending || !name.trim()}>
              {save.isPending ? "Saving…" : "Save changes"}
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
