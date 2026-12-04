"use client";

import { Save, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";
import { StepUpModal } from "@/components/step-up-modal";

type Policy = {
  mode: "confirm_all" | "autonomous_limited";
  equitiesEnabled: boolean;
  optionsEnabled: boolean;
  cryptoEnabled: boolean;
  maxSingleOrderNotional: string;
  maxDailyPlacedNotional: string;
  maxOpenOrders: number;
  allowMarketOrders: boolean;
  confirmationTtlSeconds: number;
  autonomousEquitiesEnabled: boolean;
  autonomousCryptoEnabled: boolean;
  autonomousDisclosureVersion: string | null;
  autonomousAcknowledgedAt: string | null;
  disclosureText: string;
  disclosureVersion: string;
};

type PolicyUpdateBody = {
  mode: "confirm_all" | "autonomous_limited";
  equitiesEnabled: boolean;
  optionsEnabled: boolean;
  cryptoEnabled: boolean;
  maxSingleOrderNotional: string;
  maxDailyPlacedNotional: string;
  maxOpenOrders: number;
  allowMarketOrders: boolean;
  confirmationTtlSeconds: number;
  autonomousEquitiesEnabled: boolean;
  autonomousCryptoEnabled: boolean;
  riskAcknowledged: boolean;
  acknowledgementVersion?: string;
};

export function TradingPolicyCard() {
  const queryKeys = useQueryKeys();
  const [draft, setDraft] = useState<Policy | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [message, setMessage] = useState<string>();
  const [stepUpOpen, setStepUpOpen] = useState(false);

  const policyQuery = useApiQuery<Policy>(queryKeys.tradingPolicy, "/api/settings/trading-policy", {
    staleTime: 30_000,
  });
  const policy = draft ?? policyQuery.data;

  const saveMutation = useApiMutation<{ updated: boolean }, PolicyUpdateBody>(
    "/api/settings/trading-policy",
    "PUT",
    {
      invalidates: [queryKeys.tradingPolicy, queryKeys.context],
      onSuccess: () => {
        setMessage("Trading controls updated.");
        setDraft(null);
        setAcknowledged(Boolean(policyQuery.data?.autonomousDisclosureVersion));
      },
      onError: (error) => {
        setMessage(
          error.status === 403
            ? "Verify your identity before enabling automated trading."
            : apiErrorMessage(error, "Unable to update trading controls."),
        );
      },
    },
  );

  if (!policy) {
    return (
      <article className="data-panel">
        <div className="panel-heading">
          <span>Trading controls</span>
          <span>{policyQuery.isPending ? "loading" : "unavailable"}</span>
        </div>
        {policyQuery.error ? <p className="inline-notice">{apiErrorMessage(policyQuery.error, "Trading controls are unavailable.")}</p> : null}
      </article>
    );
  }

  const current = policy;
  const autonomous = current.autonomousEquitiesEnabled || current.autonomousCryptoEnabled;

  function set<K extends keyof Policy>(key: K, value: Policy[K]) {
    setDraft((prev) => ({ ...(prev ?? current), [key]: value }));
  }

  /**
   * §11.2: a change that increases authority (persisted → draft) requires
   * step-up authentication; decreases and emergency disables apply immediately.
   */
  function increasingAuthority(): boolean {
    const persisted = policyQuery.data;
    if (!persisted) return false;
    const enablingEquity = current.autonomousEquitiesEnabled && !persisted.autonomousEquitiesEnabled;
    const enablingCrypto = current.autonomousCryptoEnabled && !persisted.autonomousCryptoEnabled;
    const enablingMode = current.mode === "autonomous_limited" && persisted.mode === "confirm_all";
    return enablingEquity || enablingCrypto || enablingMode;
  }

  function buildBody(): PolicyUpdateBody {
    return {
      mode: autonomous ? "autonomous_limited" : "confirm_all",
      equitiesEnabled: current.equitiesEnabled,
      optionsEnabled: current.optionsEnabled,
      cryptoEnabled: current.cryptoEnabled,
      maxSingleOrderNotional: current.maxSingleOrderNotional,
      maxDailyPlacedNotional: current.maxDailyPlacedNotional,
      maxOpenOrders: current.maxOpenOrders,
      allowMarketOrders: current.allowMarketOrders,
      confirmationTtlSeconds: current.confirmationTtlSeconds,
      autonomousEquitiesEnabled: current.autonomousEquitiesEnabled,
      autonomousCryptoEnabled: current.autonomousCryptoEnabled,
      riskAcknowledged: autonomous ? acknowledged : false,
      ...(autonomous && acknowledged ? { acknowledgementVersion: current.disclosureVersion } : {}),
    };
  }

  function save() {
    setMessage(undefined);
    if (increasingAuthority()) {
      setStepUpOpen(true);
      return;
    }
    saveMutation.mutate(buildBody());
  }

  function performSaveAfterStepUp() {
    saveMutation.mutate(buildBody());
  }

  return (
    <article className="data-panel policy-card">
      <div className="panel-heading">
        <span>Trading controls</span>
        <span>Set your limits</span>
      </div>
      <div className="policy-intro">
        <ShieldAlert size={19} />
        <div>
          <h2>Choose how trading can work</h2>
          <p>
            Set limits for orders and automated trading. Options always require your approval. Automated settings apply
            only to your configured automations — trades you request in chat always require your explicit approval.
          </p>
        </div>
      </div>
      <div className="policy-grid">
        <label className="switch-row">
          <span>
            <strong>Confirm every trade</strong>
            <small>Every order requires your approval before it is submitted.</small>
          </span>
          <input
            type="checkbox"
            checked={policy.mode === "confirm_all"}
            onChange={(event) => {
              if (event.target.checked) {
                set("mode", "confirm_all");
                set("autonomousEquitiesEnabled", false);
                set("autonomousCryptoEnabled", false);
              }
            }}
          />
        </label>
        <label className="switch-row">
          <span>
            <strong>Automated equities</strong>
            <small>
              Orders created by your configured automations can proceed within the limits below. Chat requests still
              require your approval.
            </small>
          </span>
          <input
            type="checkbox"
            checked={policy.autonomousEquitiesEnabled}
            onChange={(event) => {
              set("autonomousEquitiesEnabled", event.target.checked);
              if (event.target.checked) set("mode", "autonomous_limited");
            }}
          />
        </label>
        <label className="switch-row">
          <span>
            <strong>Automated crypto</strong>
            <small>
              Orders created by your configured automations can proceed within the limits below. Chat requests still
              require your approval.
            </small>
          </span>
          <input
            type="checkbox"
            checked={policy.autonomousCryptoEnabled}
            onChange={(event) => {
              set("autonomousCryptoEnabled", event.target.checked);
              if (event.target.checked) set("mode", "autonomous_limited");
            }}
          />
        </label>
        <div className="switch-row locked">
          <span>
            <strong>Options approval</strong>
            <small>Options always require explicit approval and cannot be changed here.</small>
          </span>
          <span className="status-chip warn">Always on</span>
        </div>
      </div>
      <div className="policy-limit-grid">
        <label>
          <span>Maximum per order (USD)</span>
          <input
            inputMode="decimal"
            value={policy.maxSingleOrderNotional}
            onChange={(event) => set("maxSingleOrderNotional", event.target.value)}
          />
        </label>
        <label>
          <span>Maximum per day (USD)</span>
          <input
            inputMode="decimal"
            value={policy.maxDailyPlacedNotional}
            onChange={(event) => set("maxDailyPlacedNotional", event.target.value)}
          />
        </label>
        <label>
          <span>Max open orders</span>
          <input
            inputMode="numeric"
            type="number"
            value={policy.maxOpenOrders}
            onChange={(event) => set("maxOpenOrders", Math.max(1, Math.min(500, Number(event.target.value) || 1)))}
          />
        </label>
        <label>
          <span>Approval window (minutes)</span>
          <input
            inputMode="numeric"
            type="number"
            value={Math.max(1, Math.round(policy.confirmationTtlSeconds / 60))}
            onChange={(event) =>
              set("confirmationTtlSeconds", Math.max(60, (Number(event.target.value) || 5) * 60))
            }
          />
        </label>
      </div>
      <label className="switch-row">
        <span>
          <strong>Allow market orders</strong>
          <small>When disabled, only limit and stop orders may be proposed.</small>
        </span>
        <input
          type="checkbox"
          checked={policy.allowMarketOrders}
          onChange={(event) => set("allowMarketOrders", event.target.checked)}
        />
      </label>
      {autonomous ? (
        <label className="risk-ack">
          <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
          <span>{policy.disclosureText}</span>
        </label>
      ) : null}
      {message ? <p className="inline-notice">{message}</p> : null}
      <div className="button-row">
        <button
          className="button"
          disabled={saveMutation.isPending || (autonomous && !acknowledged)}
          onClick={save}
          type="button"
        >
          <Save size={15} />
          {saveMutation.isPending ? "Saving…" : "Save controls"}
        </button>
      </div>
      <StepUpModal open={stepUpOpen} onOpenChange={setStepUpOpen} onVerified={() => performSaveAfterStepUp()} />
    </article>
  );
}
