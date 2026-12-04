"use client";

import { Clock3, Pause, Play, Plus, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { AutomationEditDrawer } from "@/components/automation-edit-drawer";
import { apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";
import { formatDateTime } from "@/lib/datetime";

import type { AutomationView as Automation } from "@/lib/automation-public-view";

type Run = {
  id: string;
  status: string;
  observedValue: string | null;
  hasError: boolean;
  evaluatedAt: string | null;
};

function describe(definition: Automation["definition"]): string {
  if (!definition) return "This automation uses an unsupported definition.";
  if (definition.type === "scheduled_order") return "Recurring scheduled order";
  if (definition.type === "scheduled_chain_action") return "Scheduled onchain action · review required";
  if (definition.type === "dca_swap") return "Recurring onchain swap";
  const source = definition.type === "chain_price_condition" ? " · Robinhood Stock Token price" : "";
  return `${definition.symbol} ${definition.comparator === "gte" ? "at or above" : "at or below"} ${definition.threshold}${source}${definition.oneShot ? " · run once" : ""}`;
}

function runStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    triggered: "Action triggered",
    skipped: "No action",
    evaluating: "In progress",
    pending: "Pending",
    failed: "Needs attention",
  };
  return labels[status] ?? "Checked";
}

function RunsSection({ automationId }: { automationId: string }) {
  const queryKeys = useQueryKeys();
  const [open, setOpen] = useState(false);
  const runs = useApiQuery<{ runs: Run[] }>(
    queryKeys.automationRuns(automationId),
    `/api/automations/${automationId}/runs`,
    {
      enabled: open,
      staleTime: 30_000,
      refetchInterval: open ? 30_000 : false,
    },
  );
  const visible = (runs.data?.runs ?? []).slice(0, 8);

  return (
    <>
      <button className="text-button" type="button" onClick={() => setOpen((value) => !value)}>
        <Clock3 size={13} />
        Run history {runs.data ? `(${runs.data.runs.length})` : ""}
      </button>
      {open && (
        <div className="table-scroll">
          <table className="financial-table">
            <thead>
              <tr>
                <th>Checked</th>
                <th>Status</th>
                <th>Result</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((run) => (
                <tr key={run.id}>
                  <td>{run.evaluatedAt ? formatDateTime(run.evaluatedAt) : "—"}</td>
                  <td>
                    <span className="status-chip">{runStatusLabel(run.status)}</span>
                  </td>
                  <td className="tabular">{run.observedValue ?? "—"}</td>
                  <td>{run.hasError ? (run.status === "failed" ? "The check could not complete." : "No action was taken for this check.") : "—"}</td>
                </tr>
              ))}
              {runs.isError ? (
                <tr><td colSpan={4}>{apiErrorMessage(runs.error, "Unable to load run history.")}</td></tr>
              ) : !runs.isPending && visible.length === 0 ? (
                <tr>
                  <td colSpan={4}>No runs yet.</td>
                </tr>
              ) : null}
              {runs.isPending ? (
                <tr>
                  <td colSpan={4}>Loading…</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function AutomationsView() {
  const queryKeys = useQueryKeys();
  const [message, setMessage] = useState<string>();
  const [naturalLanguage, setNaturalLanguage] = useState("");
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<Automation | null>(null);

  const list = useApiQuery<{ automations: Automation[] }>(queryKeys.automations, "/api/automations", {
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const automations = list.data?.automations ?? [];

  const createMutation = useApiMutation<
    { automation: Automation },
    { name: string; naturalLanguage: string }
  >("/api/automations", "POST", {
    invalidates: [queryKeys.automations],
    onSuccess: (body) => {
      setMessage(`Automation "${body.automation.name}" created.`);
      setNaturalLanguage("");
      setName("");
    },
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to create this automation.")),
  });

  const statusMutation = useApiMutation<{ error?: string }, { id: string; action: "pause" | "resume" }>(
    (variables) => `/api/automations/${variables.id}/${variables.action}`,
    "POST",
    {
      invalidates: [queryKeys.automations],
      onError: (error) => setMessage(apiErrorMessage(error, "Unable to change this automation's status.")),
    },
  );

  const disableMutation = useApiMutation<{ disabled: boolean }, { id: string }>(
    (variables) => `/api/automations/${variables.id}`,
    "DELETE",
    {
      invalidates: [queryKeys.automations],
      onError: (error) => setMessage(apiErrorMessage(error, "Unable to disable this automation.")),
    },
  );

  function create() {
    if (!naturalLanguage.trim() || !name.trim()) {
      setMessage("Give the automation a name and describe what it should do.");
      return;
    }
    setMessage(undefined);
    createMutation.mutate({ name: name.trim(), naturalLanguage: naturalLanguage.trim() });
  }

  function setStatus(automation: Automation, action: "pause" | "resume") {
    setMessage(undefined);
    statusMutation.mutate({ id: automation.id, action });
  }

  function disable(automation: Automation) {
    if (!window.confirm(`Disable automation "${automation.name}"?`)) return;
    setMessage(undefined);
    disableMutation.mutate({ id: automation.id });
  }

  return (
    <div className="section-stack">
      {message && <p role="status" className="inline-notice">{message}</p>}
      <article className="data-panel">
        <div className="panel-heading">
          <span>Create automation</span>
          <span>Set it once, run automatically</span>
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="automation-name">Name</label>
            <input
              id="automation-name"
              placeholder="e.g. Monthly DCA into VOO"
              value={name}
              maxLength={160}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="field field-span-full">
            <label htmlFor="automation-nl">Describe what you want it to do</label>
            <textarea
              id="automation-nl"
              placeholder="e.g. Buy 1 share of NVDA at market every Monday at 9:30am New York time."
              maxLength={4000}
              value={naturalLanguage}
              onChange={(event) => setNaturalLanguage(event.target.value)}
            />
          </div>
        </div>
        <div className="button-row">
          <button
            className="button"
            disabled={createMutation.isPending || !name.trim() || !naturalLanguage.trim()}
            onClick={create}
            type="button"
          >
            <Plus size={15} />
            {createMutation.isPending ? "Creating…" : "Create automation"}
          </button>
        </div>
        <p className="metric-detail">Describe a concrete brokerage order and either a recurring schedule or an equity or crypto price condition. Option orders can be scheduled, but option prices cannot trigger an automation. Your trading controls may require approval.</p>
      </article>

      {automations.map((automation) => (
        <article className="automation-card" key={automation.id}>
          <div className="panel-heading">
            <h3>{automation.name}</h3>
            <span
              className={`status-chip ${automation.status === "active" ? "positive" : automation.status === "paused" ? "warn" : ""}`}
            >
              {automation.status}
            </span>
          </div>
          <p className="definition-text">{describe(automation.definition)}</p>
          <div className="automation-meta">
            <span>
              Next check{" "}
              <strong>{automation.nextEvaluationAt ? formatDateTime(automation.nextEvaluationAt) : "—"}</strong>
            </span>
            <span>
              Last checked{" "}
              <strong>{automation.lastEvaluatedAt ? formatDateTime(automation.lastEvaluatedAt) : "—"}</strong>
            </span>
          </div>
          <RunsSection automationId={automation.id} />
          <div className="button-row">
            <button className="button secondary" type="button" onClick={() => setEditing(automation)}>
              <Pencil size={14} />
              Edit
            </button>
            {automation.status === "active" ? (
              <button
                className="button secondary"
                type="button"
                onClick={() => setStatus(automation, "pause")}
                disabled={statusMutation.isPending}
              >
                <Pause size={14} />
                Pause
              </button>
            ) : (automation.status === "paused" || automation.status === "error") && automation.definition ? (
              <button
                className="button secondary"
                type="button"
                onClick={() => setStatus(automation, "resume")}
                disabled={statusMutation.isPending}
              >
                <Play size={14} />
                Resume
              </button>
            ) : null}
            <button
              className="button danger"
              type="button"
              onClick={() => disable(automation)}
              disabled={disableMutation.isPending || automation.status === "disabled"}
            >
              <Trash2 size={14} />
              Disable
            </button>
          </div>
        </article>
      ))}
      {list.isError && <p role="alert" className="inline-notice">{apiErrorMessage(list.error, "Unable to load automations.")}</p>}
      {list.isPending && <p role="status" className="inline-notice">Loading automations…</p>}
      {list.isSuccess && automations.length === 0 && !createMutation.isPending && (
        <div className="empty-panel">
          <strong>No automations yet</strong>
          <p>Describe a scheduled order or a concrete price condition above.</p>
        </div>
      )}
      {editing && (
        <AutomationEditDrawer
          automation={editing}
          key={editing.id}
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
        />
      )}
    </div>
  );
}
