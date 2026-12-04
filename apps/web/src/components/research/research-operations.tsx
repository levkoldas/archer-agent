"use client";

import { useState } from "react";
import Link from "next/link";
import type { EquityAdrQuoteBasis, EquityOperationsSnapshot, EquitySharesBasis } from "@robinhood-agent/shared";
import { Button } from "@/components/ui/button";
import { formatResearchDateTime } from "@/lib/equity-research-format";

type IdentityDecision = {
  securityId: string | null;
  candidateId: string | null;
  reason: string;
  adrRatio: string | null;
  adrQuoteBasis: EquityAdrQuoteBasis;
  sharesBasis: EquitySharesBasis;
};

function responseError(response: Response, fallback: string): Promise<string> {
  return response
    .json()
    .then((body: unknown) => {
      if (!body || typeof body !== "object") return fallback;
      const record = body as Record<string, unknown>;
      if (typeof record["message"] === "string") return record["message"];
      const error = record["error"];
      if (error && typeof error === "object" && typeof (error as Record<string, unknown>)["message"] === "string") {
        return String((error as Record<string, unknown>)["message"]);
      }
      return fallback;
    })
    .catch(() => fallback);
}

function formatBytes(value: number): string {
  if (value < 1_024) return `${value} B`;
  if (value < 1_048_576) return `${(value / 1_024).toFixed(1)} KiB`;
  if (value < 1_073_741_824) return `${(value / 1_048_576).toFixed(1)} MiB`;
  return `${(value / 1_073_741_824).toFixed(2)} GiB`;
}

function readableMetricName(value: string): string {
  return value
    .replace(/^equity_research_/, "")
    .replace(/_(total|seconds)$/, "")
    .replaceAll("_", " ");
}

export function ResearchOperations({ initial }: { initial: EquityOperationsSnapshot }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [rebuildTarget, setRebuildTarget] = useState("");

  async function refresh(): Promise<void> {
    const response = await fetch("/api/equity-research/operations", { cache: "no-store" });
    if (!response.ok) {
      setMessage(await responseError(response, "Unable to refresh operations data."));
      return;
    }
    setSnapshot((await response.json()) as EquityOperationsSnapshot);
  }

  async function action(key: string, body: unknown): Promise<void> {
    setBusy(key);
    setMessage(null);
    try {
      const response = await fetch("/api/equity-research/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setMessage(await responseError(response, "The requested operation failed."));
        return;
      }
      setMessage("Operation accepted.");
      await refresh();
    } catch {
      setMessage("The operations service is unavailable.");
    } finally {
      setBusy(null);
    }
  }

  async function decide(linkId: string, decision: IdentityDecision): Promise<void> {
    setBusy(linkId);
    setMessage(null);
    try {
      const response = await fetch(`/api/equity-research/operations/identity/${linkId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(decision),
      });
      if (!response.ok) {
        setMessage(await responseError(response, "The identity decision failed."));
        return;
      }
      setMessage("Locked identity decision saved.");
      await refresh();
    } catch {
      setMessage("The identity service is unavailable.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground text-xs">
          Snapshot {formatResearchDateTime(snapshot.generatedAt)}. Provider controls and identity decisions are durable.
        </p>
        <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
          Refresh snapshot
        </Button>
      </div>

      {message ? (
        <div
          role="status"
          aria-live="polite"
          className="border-border/55 bg-card/40 rounded-lg border px-3 py-2 text-xs"
        >
          {message}
        </div>
      ) : null}

      <section className="border-border/55 bg-card/35 rounded-xl border p-4" aria-labelledby="targeted-rebuild-heading">
        <h2 id="targeted-rebuild-heading" className="text-sm font-semibold">
          Targeted deterministic rebuild
        </h2>
        <p className="text-muted-foreground mt-1 text-xs">
          Enter a stable issuer or security UUID. Issuer rebuilds re-normalize the latest stored Company Facts payload
          before rebuilding every linked security; no provider fetch is performed.
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Issuer or security UUID</span>
            <input
              value={rebuildTarget}
              onChange={(event) => setRebuildTarget(event.target.value.trim())}
              placeholder="Stable issuer or security UUID"
              className="border-input bg-background h-9 w-full rounded-lg border px-3 font-mono text-xs"
            />
          </label>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy === "rebuild-issuer" || !rebuildTarget}
            onClick={() => void action("rebuild-issuer", { action: "rebuild_issuer", issuerId: rebuildTarget })}
          >
            Rebuild issuer
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy === "rebuild-security" || !rebuildTarget}
            onClick={() => void action("rebuild-security", { action: "rebuild_security", securityId: rebuildTarget })}
          >
            Rebuild security
          </Button>
        </div>
      </section>

      <section aria-labelledby="queue-heading">
        <h2 id="queue-heading" className="sr-only">
          Queue status
        </h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {Object.entries(snapshot.queue).map(([label, value]) => (
            <StatCard key={label} label={`Queue ${label}`} value={value.toLocaleString()} />
          ))}
        </div>
      </section>

      <section className="border-border/55 bg-card/35 rounded-xl border" aria-labelledby="provider-heading">
        <div className="border-border/45 border-b p-4">
          <h2 id="provider-heading" className="text-sm font-semibold">
            Provider synchronization
          </h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Pauses are checked before every upstream-backed worker job; local reads continue while a provider is paused.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Provider / resource</th>
                <th className="px-3 py-3">Last success</th>
                <th className="px-3 py-3">Oldest due</th>
                <th className="px-3 py-3 text-right">Success rows</th>
                <th className="px-3 py-3 text-right">Failures</th>
                <th className="px-3 py-3">Control</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.providers.map((provider) => {
                const paused = Boolean(provider.pausedUntil && new Date(provider.pausedUntil) > new Date());
                const controllable = ["sec", "openfigi", "ecb"].includes(provider.provider);
                return (
                  <tr key={`${provider.provider}:${provider.resourceType}`} className="border-border/45 border-t">
                    <td className="px-4 py-3 font-medium">
                      {provider.provider} / {provider.resourceType}
                    </td>
                    <td className="text-muted-foreground px-3 py-3">
                      {formatResearchDateTime(provider.lastSuccessAt)}
                    </td>
                    <td className="text-muted-foreground px-3 py-3">{formatResearchDateTime(provider.oldestDueAt)}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{provider.successes.toLocaleString()}</td>
                    <td className="px-3 py-3 text-right tabular-nums">{provider.failures.toLocaleString()}</td>
                    <td className="px-3 py-3">
                      {paused ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={busy === provider.provider}
                          onClick={() =>
                            void action(provider.provider, {
                              action: "pause_provider",
                              provider: provider.provider,
                              pausedUntil: null,
                            })
                          }
                        >
                          Resume
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy === provider.provider || !controllable}
                          onClick={() =>
                            void action(provider.provider, {
                              action: "pause_provider",
                              provider: provider.provider,
                              pausedUntil: new Date(Date.now() + 3_600_000).toISOString(),
                            })
                          }
                        >
                          Pause 1h
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {snapshot.providers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-muted-foreground px-4 py-8 text-center">
                    No provider sync state has been recorded yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="identity-heading">
        <div>
          <h2 id="identity-heading" className="text-sm font-semibold">
            Identity and coverage
          </h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Every token retains a stable research page, including unresolved and rejected mappings.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {Object.entries(snapshot.identity).map(([label, value]) => (
            <StatCard key={label} label={`Identity ${label}`} value={value.toLocaleString()} />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {Object.entries(snapshot.coverage).map(([label, value]) => (
            <StatCard key={label} label={`Coverage ${label}`} value={value.toLocaleString()} compact />
          ))}
        </div>
      </section>

      <section className="border-border/55 bg-card/35 rounded-xl border p-4" aria-labelledby="review-heading">
        <h2 id="review-heading" className="text-sm font-semibold">
          Identity and valuation-basis review
        </h2>
        <p className="text-muted-foreground mt-1 text-xs">
          Accept a scored candidate, repair a stable security mapping, or explicitly set ADR/share bases. Decisions are
          locked and audited.
        </p>
        <div className="mt-4 space-y-4">
          {snapshot.reviewCandidates.map((candidate) => (
            <IdentityReviewRow
              key={candidate.linkId}
              candidate={candidate}
              busy={busy === candidate.linkId}
              onDecide={decide}
              onRequeue={() => action(candidate.linkId, { action: "requeue_identity", linkId: candidate.linkId })}
            />
          ))}
          {snapshot.reviewCandidates.length === 0 ? (
            <p className="border-border/55 text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-xs">
              No unresolved identity links require review.
            </p>
          ) : null}
        </div>
      </section>

      <section className="border-border/55 bg-card/35 rounded-xl border" aria-labelledby="identity-history-heading">
        <div className="border-border/45 border-b p-4">
          <h2 id="identity-history-heading" className="text-sm font-semibold">
            Append-only identity decision history
          </h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Automated resolutions and reviewer overrides retain actor, reason, evidence, and before/after state even
            when the current mapping changes.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Decision</th>
                <th className="px-3 py-3">Security</th>
                <th className="px-3 py-3">Actor / time</th>
                <th className="px-3 py-3">Reason</th>
                <th className="px-3 py-3">Audit evidence</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.identityDecisions.map((decision) => (
                <tr key={decision.id} className="border-border/45 border-t align-top">
                  <td className="px-4 py-3">
                    <div className="font-medium">{decision.decision.replaceAll("_", " ")}</div>
                    <div className="text-muted-foreground mt-1 font-mono text-[0.6rem]">
                      {decision.tokenSymbol} · {decision.linkId}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    {decision.securityId ? (
                      <Link
                        prefetch={false}
                        href={`/research/${decision.securityId}`}
                        className="text-primary font-mono hover:underline"
                      >
                        {decision.securityId}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">Unassigned</span>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <div className="font-mono text-[0.65rem]">{decision.actor}</div>
                    <div className="text-muted-foreground mt-1">{formatResearchDateTime(decision.createdAt)}</div>
                  </td>
                  <td className="text-muted-foreground max-w-xs px-3 py-3">{decision.reason}</td>
                  <td className="px-3 py-3">
                    <details>
                      <summary className="text-primary cursor-pointer hover:underline">Inspect states</summary>
                      <pre className="border-border/45 bg-background/40 mt-2 max-w-md overflow-auto whitespace-pre-wrap rounded-lg border p-2 text-[0.6rem]">
                        {JSON.stringify(
                          {
                            candidateId: decision.candidateId,
                            prior: decision.priorState,
                            next: decision.nextState,
                            evidence: decision.evidence,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  </td>
                </tr>
              ))}
              {snapshot.identityDecisions.length === 0 ? (
                <tr>
                  <td colSpan={5} className="text-muted-foreground px-4 py-8 text-center">
                    No identity decisions have been recorded yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className="border-border/55 bg-card/35 rounded-xl border" aria-labelledby="failed-heading">
        <div className="border-border/45 border-b p-4">
          <h2 id="failed-heading" className="text-sm font-semibold">
            Failed jobs
          </h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Manual retry resets the attempt counter and returns only a failed job to the waiting queue.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Job</th>
                <th className="px-3 py-3">Finished</th>
                <th className="px-3 py-3 text-right">Attempts</th>
                <th className="px-3 py-3">Failure</th>
                <th className="px-3 py-3">Control</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.failedJobs.map((job) => (
                <tr key={job.id} className="border-border/45 border-t">
                  <td className="px-4 py-3">
                    <div className="font-medium">{job.name}</div>
                    <div
                      className="text-muted-foreground mt-0.5 max-w-64 truncate font-mono text-[0.62rem]"
                      title={job.id}
                    >
                      {job.id}
                    </div>
                  </td>
                  <td className="text-muted-foreground px-3 py-3">{formatResearchDateTime(job.finishedAt)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{job.attemptsMade}</td>
                  <td className="text-muted-foreground max-w-sm px-3 py-3">
                    <span className="line-clamp-2" title={job.failedReason ?? undefined}>
                      {job.failedReason ?? "No failure reason recorded"}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy === job.id}
                      onClick={() => void action(job.id, { action: "retry_failed_job", jobId: job.id })}
                    >
                      Retry
                    </Button>
                  </td>
                </tr>
              ))}
              {snapshot.failedJobs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="text-muted-foreground px-4 py-8 text-center">
                    No retained failed jobs.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <section className="border-border/55 bg-card/35 rounded-xl border p-4" aria-labelledby="stale-heading">
        <h2 id="stale-heading" className="text-sm font-semibold">
          Stale issuers
        </h2>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          {snapshot.staleIssuers.map((issuer) => (
            <div key={issuer.issuerId} className="border-border/45 flex items-center gap-3 rounded-lg border p-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium">{issuer.legalName}</div>
                <div className="text-muted-foreground mt-0.5 text-[0.65rem]">
                  CIK {issuer.cik ?? "unresolved"} · {issuer.coverageTier} · last sync{" "}
                  {formatResearchDateTime(issuer.lastSuccessAt)}
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy === issuer.issuerId}
                onClick={() => void action(issuer.issuerId, { action: "sync_issuer", issuerId: issuer.issuerId })}
              >
                Sync
              </Button>
            </div>
          ))}
          {snapshot.staleIssuers.length === 0 ? (
            <p className="text-muted-foreground text-xs">No stale issuers.</p>
          ) : null}
        </div>
      </section>

      <section className="grid gap-3 md:grid-cols-3">
        <div className="border-border/55 bg-card/40 rounded-xl border p-4">
          <h2 className="text-sm font-semibold">Document storage</h2>
          <dl className="text-muted-foreground mt-3 space-y-2 text-xs">
            <DataPair label="Pending" value={snapshot.documents.pending.toLocaleString()} />
            <DataPair label="Failed / too large" value={snapshot.documents.failed.toLocaleString()} />
            <DataPair label="Database text bytes" value={formatBytes(snapshot.documents.storedBytes)} />
          </dl>
        </div>
        <div className="border-border/55 bg-card/40 rounded-xl border p-4">
          <h2 className="text-sm font-semibold">Normalizer distribution</h2>
          <dl className="text-muted-foreground mt-3 space-y-2 text-xs">
            {snapshot.normalizerVersions.map((version) => (
              <DataPair key={version.version} label={version.version} value={version.count.toLocaleString()} />
            ))}
            {snapshot.normalizerVersions.length === 0 ? <p>No normalized observations yet.</p> : null}
          </dl>
        </div>
        <div className="border-border/55 bg-card/40 rounded-xl border p-4">
          <h2 className="text-sm font-semibold">Normalization diagnostics</h2>
          <dl className="text-muted-foreground mt-3 max-h-48 space-y-2 overflow-auto text-xs">
            {snapshot.normalizationDiagnostics.map((diagnostic) => (
              <DataPair
                key={diagnostic.reason}
                label={diagnostic.reason.replaceAll("_", " ")}
                value={diagnostic.count.toLocaleString()}
              />
            ))}
            {snapshot.normalizationDiagnostics.length === 0 ? <p>No rejected fact candidates yet.</p> : null}
          </dl>
        </div>
      </section>

      <section className="border-border/55 bg-card/35 rounded-xl border" aria-labelledby="telemetry-heading">
        <div className="border-border/45 border-b p-4">
          <h2 id="telemetry-heading" className="text-sm font-semibold">
            Today&apos;s telemetry
          </h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Cross-worker counters, current gauges, and observation means retained in shared Valkey.
          </p>
        </div>
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="bg-background text-muted-foreground sticky top-0">
              <tr>
                <th className="px-4 py-3">Metric</th>
                <th className="px-3 py-3">Labels</th>
                <th className="px-3 py-3">Kind</th>
                <th className="px-3 py-3 text-right">Value</th>
                <th className="px-3 py-3 text-right">Samples</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.telemetry.map((metric, index) => (
                <tr
                  key={`${metric.name}:${JSON.stringify(metric.labels)}:${index}`}
                  className="border-border/45 border-t"
                >
                  <td className="px-4 py-3 font-medium capitalize">{readableMetricName(metric.name)}</td>
                  <td className="text-muted-foreground px-3 py-3 font-mono text-[0.65rem]">
                    {Object.entries(metric.labels)
                      .map(([key, value]) => `${key}=${value}`)
                      .join(" · ") || "—"}
                  </td>
                  <td className="text-muted-foreground px-3 py-3">{metric.kind}</td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {metric.value.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                  </td>
                  <td className="text-muted-foreground px-3 py-3 text-right tabular-nums">
                    {metric.count?.toLocaleString() ?? "—"}
                  </td>
                </tr>
              ))}
              {snapshot.telemetry.length === 0 ? (
                <tr>
                  <td colSpan={5} className="text-muted-foreground px-4 py-8 text-center">
                    No telemetry samples have been recorded today.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function StatCard({ label, value, compact = false }: { label: string; value: string; compact?: boolean }) {
  return (
    <div className="border-border/55 bg-card/40 rounded-xl border p-3">
      <div className="text-muted-foreground truncate text-[0.65rem] uppercase" title={label}>
        {label}
      </div>
      <div className={`mt-1 font-semibold tabular-nums ${compact ? "text-lg" : "text-xl"}`}>{value}</div>
    </div>
  );
}

function DataPair({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt>{label}</dt>
      <dd className="text-foreground font-mono tabular-nums">{value}</dd>
    </div>
  );
}

function adrBasis(value: string): EquityAdrQuoteBasis {
  return value === "adr" || value === "ordinary" ? value : "unknown";
}

function sharesBasis(value: string): EquitySharesBasis {
  return value === "security_class" || value === "issuer_total" || value === "adr" || value === "ordinary"
    ? value
    : "unknown";
}

function IdentityReviewRow({
  candidate,
  busy,
  onDecide,
  onRequeue,
}: {
  candidate: EquityOperationsSnapshot["reviewCandidates"][number];
  busy: boolean;
  onDecide: (linkId: string, decision: IdentityDecision) => Promise<void>;
  onRequeue: () => Promise<void>;
}) {
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(candidate.candidates[0]?.id ?? null);
  const [securityId, setSecurityId] = useState(
    candidate.status === "resolved" ? (candidate.currentSecurityId ?? "") : "",
  );
  const [reason, setReason] = useState("Reviewed against canonical issuer, security-class, and exchange evidence");
  const [adrRatio, setAdrRatio] = useState(candidate.adrRatio ?? "");
  const [quoteBasis, setQuoteBasis] = useState<EquityAdrQuoteBasis>(candidate.adrQuoteBasis);
  const [shareBasis, setShareBasis] = useState<EquitySharesBasis>(candidate.sharesBasis);
  const cleanSecurityId = securityId.trim();
  const cleanRatio = adrRatio.trim();
  const ratioValid = !cleanRatio || (/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleanRatio) && Number(cleanRatio) > 0);
  const reasonValid = reason.trim().length >= 3;

  function decision(target: "candidate" | "security" | "reject"): IdentityDecision {
    return {
      securityId: target === "security" ? cleanSecurityId : null,
      candidateId: target === "candidate" ? selectedCandidateId : null,
      reason: reason.trim(),
      adrRatio: cleanRatio || null,
      adrQuoteBasis: quoteBasis,
      sharesBasis: shareBasis,
    };
  }

  return (
    <article className="border-border/45 bg-background/20 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold">
            {candidate.tokenSymbol} · {candidate.tokenName}
          </h3>
          <p className="text-muted-foreground mt-1 text-[0.65rem]">
            {candidate.status} · {candidate.candidateCount} candidates · top score {candidate.topScore ?? "n/a"} ·
            updated {formatResearchDateTime(candidate.updatedAt)}
          </p>
          <p className="text-muted-foreground mt-1 font-mono text-[0.6rem]">
            Current security {candidate.currentSecurityId ?? "not assigned"}
            {candidate.securityType ? ` · ${candidate.securityType}` : ""}
          </p>
          <p className="text-muted-foreground mt-1 break-all font-mono text-[0.6rem]">
            RHJ asset {candidate.rhjAssetId ?? "not supplied"} · chain {candidate.chainId} · token{" "}
            {candidate.tokenAddress} · ISIN {candidate.subjectIsin ?? "not supplied"}
          </p>
          <a
            href="https://api.robinhood.com/rhj/assets"
            target="_blank"
            rel="noreferrer"
            className="text-primary mt-1 inline-block text-[0.65rem] hover:underline"
          >
            Open RHJ registry source
          </a>
        </div>
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void onRequeue()}>
          Re-run resolver
        </Button>
      </div>

      <fieldset className="mt-4">
        <legend className="text-muted-foreground text-[0.68rem] font-medium uppercase tracking-wide">
          Scored candidates
        </legend>
        <div className="mt-2 grid gap-2 lg:grid-cols-2">
          {candidate.candidates.map((option) => {
            const selected = selectedCandidateId === option.id;
            return (
              <div
                key={option.id}
                className={`rounded-lg border transition-colors ${selected ? "border-primary/70 bg-primary/10" : "border-border/45"}`}
              >
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setSelectedCandidateId(option.id);
                    setSecurityId("");
                  }}
                  className="focus-visible:ring-ring block w-full p-3 text-left focus-visible:outline-none focus-visible:ring-2"
                >
                  <span className="flex items-center justify-between gap-3">
                    <span className="truncate text-xs font-medium">{option.name}</span>
                    <span className="font-mono text-[0.65rem] tabular-nums">{option.score}</span>
                  </span>
                  <span className="text-muted-foreground mt-1 block text-[0.65rem]">
                    {option.provider} · {option.ticker ?? "no ticker"}
                    {option.exchange ? ` / ${option.exchange}` : ""} · {option.securityType}
                  </span>
                  <span className="text-muted-foreground mt-1 block break-all text-[0.6rem]">
                    Provider ID {option.providerId ?? "—"} · CIK {option.cik ?? "—"} · ISIN {option.isin ?? "—"} · FIGI{" "}
                    {option.figi ?? "—"}
                  </span>
                  {option.contradictions.length > 0 ? (
                    <span className="mt-1 block text-[0.6rem] text-amber-200">{option.contradictions.join(", ")}</span>
                  ) : null}
                </button>
                {option.cik || (option.provider === "openfigi" && option.figi) ? (
                  <div className="border-border/35 text-primary flex gap-3 border-t px-3 py-2 text-[0.6rem]">
                    {option.cik ? (
                      <a
                        href={`https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(option.cik)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:underline"
                      >
                        SEC issuer source
                      </a>
                    ) : null}
                    {option.provider === "openfigi" && option.figi ? (
                      <a
                        href={`https://www.openfigi.com/id/${encodeURIComponent(option.figi)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:underline"
                      >
                        OpenFIGI source
                      </a>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {candidate.candidates.length === 0 ? (
            <p className="text-muted-foreground text-xs">No viable candidates were retained.</p>
          ) : null}
        </div>
      </fieldset>

      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="text-muted-foreground text-[0.68rem]">
          Existing security UUID
          <input
            value={securityId}
            onChange={(event) => {
              setSecurityId(event.target.value);
              if (event.target.value) setSelectedCandidateId(null);
            }}
            placeholder="Optional reviewed target"
            className="border-input bg-background text-foreground mt-1 h-9 w-full rounded-lg border px-2 font-mono text-xs"
          />
        </label>
        <label className="text-muted-foreground text-[0.68rem]">
          ADR ratio
          <input
            value={adrRatio}
            onChange={(event) => setAdrRatio(event.target.value)}
            inputMode="decimal"
            placeholder="e.g. 2"
            aria-invalid={!ratioValid}
            className="border-input bg-background text-foreground mt-1 h-9 w-full rounded-lg border px-2 text-xs"
          />
        </label>
        <label className="text-muted-foreground text-[0.68rem]">
          Quote basis
          <select
            value={quoteBasis}
            onChange={(event) => setQuoteBasis(adrBasis(event.target.value))}
            className="border-input bg-background text-foreground mt-1 h-9 w-full rounded-lg border px-2 text-xs"
          >
            <option value="unknown">Unknown</option>
            <option value="adr">ADR</option>
            <option value="ordinary">Ordinary share</option>
          </select>
        </label>
        <label className="text-muted-foreground text-[0.68rem]">
          Shares basis
          <select
            value={shareBasis}
            onChange={(event) => setShareBasis(sharesBasis(event.target.value))}
            className="border-input bg-background text-foreground mt-1 h-9 w-full rounded-lg border px-2 text-xs"
          >
            <option value="unknown">Unknown</option>
            <option value="security_class">Security class</option>
            <option value="issuer_total">Issuer total</option>
            <option value="adr">ADR</option>
            <option value="ordinary">Ordinary share</option>
          </select>
        </label>
      </div>

      <label className="text-muted-foreground mt-3 block text-[0.68rem]">
        Audit reason
        <input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={500}
          className="border-input bg-background text-foreground mt-1 h-9 w-full rounded-lg border px-2 text-xs"
        />
      </label>

      <p className="text-muted-foreground mt-2 text-[0.65rem]">
        ADR ratio is ordinary shares represented by one ADR. Set both quote and shares bases so class-adjustment
        direction is explicit.
      </p>
      {!ratioValid ? (
        <p className="text-destructive mt-2 text-xs">ADR ratio must be a positive plain decimal.</p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || !reasonValid || !ratioValid || !selectedCandidateId}
          onClick={() => void onDecide(candidate.linkId, decision("candidate"))}
        >
          Accept candidate
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy || !reasonValid || !ratioValid || !cleanSecurityId}
          onClick={() => void onDecide(candidate.linkId, decision("security"))}
        >
          Link existing security
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy || !reasonValid}
          onClick={() => {
            if (
              window.confirm(
                `Reject the identity mapping for ${candidate.tokenSymbol}? The stable placeholder remains visible.`,
              )
            ) {
              void onDecide(candidate.linkId, decision("reject"));
            }
          }}
        >
          Reject mapping
        </Button>
      </div>
    </article>
  );
}
