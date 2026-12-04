"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import {
  analysisInputSchema,
  analysisHandleSchema,
  analysisSummarySchema,
  analysisCapabilitySchema,
  analysisSectionPageSchema,
  analysisSectionIds,
  analysisEvidenceSchema,
  analysisEventTypes,
  type AnalysisMetric,
  type AnalysisRow,
  type AnalysisSummary,
} from "@robinhood-agent/shared";
import { apiFetch } from "@/lib/api";
import { AnalysisChart } from "./token-analysis-chart";
const control =
  "rounded-lg border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50";
const box = "rounded-xl border border-border bg-card p-4";
const running = (status: string) => ["queued", "collecting", "calculating"].includes(status);
const label = (text: string) =>
  text
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll(".", " · ");
const printable = (value: unknown): string => (Array.isArray(value) ? value.join(", ") : String(value));
const historySchema = z.object({
  items: z.array(
    analysisSummarySchema.pick({
      analysisId: true,
      status: true,
      revision: true,
      reportUrl: true,
      target: true,
      createdAt: true,
      completedAt: true,
      coverage: true,
      dataValidity: true,
    }),
  ),
  nextCursor: z.string().nullable(),
});
export function TokenAnalysisWorkspace() {
  const router = useRouter(),
    search = useSearchParams(),
    [address, setAddress] = useState(search.get("address") ?? ""),
    [days, setDays] = useState(30),
    [cursor, setCursor] = useState<string | null>(null),
    [status, setStatus] = useState("");
  const key = useRef<{ body: string; key: string } | null>(null);
  const parsed = analysisInputSchema.safeParse({ address, historyDays: days });
  const history = useQuery({
    queryKey: ["token-analysis", "history", status, cursor],
    queryFn: async ({ signal }) =>
      historySchema.parse(
        await apiFetch(
          `/api/token-analysis?limit=20${status ? `&status=${status}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          { signal },
        ),
      ),
  });
  const capabilities = useQuery({
    queryKey: ["token-analysis", "capabilities"],
    queryFn: async ({ signal }) =>
      z
        .object({ providers: z.array(analysisCapabilitySchema) })
        .parse(await apiFetch("/api/token-analysis/capabilities", { signal })),
    staleTime: 60000,
  });
  const request = useMutation({
    mutationFn: async () => {
      const body = JSON.stringify(analysisInputSchema.parse({ address, historyDays: days }));
      if (key.current?.body !== body) key.current = { body, key: crypto.randomUUID() };
      return analysisHandleSchema.parse(
        await apiFetch("/api/token-analysis", {
          method: "POST",
          headers: { "idempotency-key": key.current.key },
          body,
        }),
      );
    },
    onSuccess: (report) => router.push(report.reportUrl),
  });
  return (
    <div className="space-y-6">
      <form
        className={`${box} space-y-4`}
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed.success) request.mutate();
        }}
      >
        <div>
          <h2 className="text-lg font-semibold">Inspect a token</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Contract evidence, market liquidity and token economics on Robinhood Chain. Your saved reports are private.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem_auto]">
          <label className="space-y-1 text-sm">
            Contract address
            <input
              className={`${control} w-full font-mono`}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                key.current = null;
              }}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="address-help"
              required
            />
          </label>
          <label className="space-y-1 text-sm">
            History window
            <select className={`${control} w-full`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[7, 30, 90, 180, 365].map((n) => (
                <option value={n} key={n}>
                  {n} days
                </option>
              ))}
            </select>
          </label>
          <button
            className={`${control} self-end bg-primary text-primary-foreground`}
            disabled={!parsed.success || request.isPending}
          >
            {request.isPending ? "Creating report…" : "Analyze token"}
          </button>
        </div>
        <p id="address-help" className="text-xs text-muted-foreground">
          Mainnet · 4663. Enter the complete EVM address. Mixed-case addresses must have a valid checksum.
        </p>
        {address && !parsed.success && (
          <p role="alert" className="text-sm text-destructive">
            {parsed.error.issues[0]?.message}
          </p>
        )}
        <ErrorNotice error={request.error} />
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Your reports</h2>
        <label className="text-sm">
          Status{" "}
          <select
            className={control}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setCursor(null);
            }}
          >
            <option value="">All reports</option>
            {["queued", "collecting", "completed", "partial", "failed", "cancelled"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <ErrorNotice error={history.error} retry={() => void history.refetch()} />
      {history.isPending && <Loading />}
      {history.data?.items.length === 0 && (
        <p className={box}>No reports yet. Analyze a contract to start collecting evidence.</p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {history.data?.items.map((r) => (
          <Link
            className={`${box} transition-colors hover:border-primary focus-visible:outline-2 focus-visible:outline-primary`}
            href={r.reportUrl}
            key={r.analysisId}
          >
            <div className="flex justify-between gap-2">
              <strong>{r.target.symbol ?? r.target.name ?? "Token analysis"}</strong>
              <span className="text-xs text-muted-foreground">
                {r.status} · r{r.revision ?? "—"}
              </span>
            </div>
            <p className="my-2 font-mono text-xs break-all">{r.target.address}</p>
            <p className="text-xs text-muted-foreground">
              {new Date(r.createdAt).toLocaleString()} · {r.coverage.known}/{r.coverage.applicable} known ·{" "}
              {r.dataValidity}
            </p>
          </Link>
        ))}
      </div>
      <div className="flex gap-2">
        {cursor && (
          <button className={control} onClick={() => setCursor(null)}>
            Newest
          </button>
        )}
        {history.data?.nextCursor && (
          <button className={control} onClick={() => setCursor(history.data.nextCursor)}>
            Older reports
          </button>
        )}
      </div>
      <details className={box}>
        <summary className="cursor-pointer font-medium">Source capabilities</summary>
        <p className="my-3 text-sm text-muted-foreground">
          Optional sources depend on operator configuration, provider coverage, and entitlements. Missing coverage is
          shown in each report.
        </p>
        <ErrorNotice error={capabilities.error} retry={() => void capabilities.refetch()} />
        {capabilities.isPending && <Loading />}
        <div className="grid gap-3 md:grid-cols-2">
          {capabilities.data?.providers.map((c) => (
            <div key={`${c.provider}-${c.feature}`} className="border-t border-border py-2 text-sm">
              <strong>{c.provider}</strong> · {label(c.feature)} · {c.status}
              <p className="text-xs text-muted-foreground">{c.limitations.join(" · ")}</p>
              {c.documentationUrl && (
                <a href={c.documentationUrl} target="_blank" rel="noreferrer" className="text-primary underline">
                  Source documentation
                </a>
              )}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
export function TokenAnalysisReport({ analysisId }: { analysisId: string }) {
  const search = useSearchParams(),
    router = useRouter(),
    client = useQueryClient();
  const initial = Number(search.get("revision"));
  const [pinned, setPinned] = useState<number | null>(Number.isSafeInteger(initial) && initial > 0 ? initial : null),
    [tab, setTab] = useState<(typeof analysisSectionIds)[number]>("overview"),
    [view, setView] = useState(""),
    [cursor, setCursor] = useState<string | null>(null),
    [seriesId, setSeriesId] = useState(""),
    [poolId, setPoolId] = useState(""),
    [eventType, setEventType] = useState(""),
    [evidenceId, setEvidenceId] = useState<string | null>(null),
    [previousId, setPreviousId] = useState(""),
    [previousRevision, setPreviousRevision] = useState(1),
    [comparison, setComparison] = useState(false),
    [deleteConfirm, setDeleteConfirm] = useState(false);
  const refreshKey = useRef<string | null>(null);
  const latest = useQuery({
    queryKey: ["token-analysis", analysisId, "summary"],
    queryFn: async ({ signal }) =>
      analysisSummarySchema.parse(await apiFetch(`/api/token-analysis/${analysisId}`, { signal })),
    refetchInterval: (q) => (q.state.data && running(q.state.data.status) ? q.state.data.pollAfterMs : false),
    refetchIntervalInBackground: false,
  });
  const fixed = useQuery({
    queryKey: ["token-analysis", analysisId, "summary", pinned],
    queryFn: async ({ signal }) =>
      analysisSummarySchema.parse(await apiFetch(`/api/token-analysis/${analysisId}?revision=${pinned}`, { signal })),
    enabled: pinned !== null,
    staleTime: Infinity,
  });
  const report = pinned ? fixed.data : latest.data,
    revision = pinned ?? report?.revision;
  const query = new URLSearchParams({ revision: String(revision), limit: "25" });
  if (view) query.set("view", view);
  if (cursor) query.set("cursor", cursor);
  if (seriesId) query.set("seriesId", seriesId);
  if (poolId) query.set("poolId", poolId);
  if (eventType) query.set("eventType", eventType);
  if (comparison && tab === "overview") {
    query.set("previousAnalysisId", previousId);
    query.set("previousRevision", String(previousRevision));
  }
  const section = useQuery({
    queryKey: ["token-analysis", analysisId, revision, tab, query.toString()],
    queryFn: async ({ signal }) =>
      analysisSectionPageSchema.parse(
        await apiFetch(`/api/token-analysis/${analysisId}/sections/${tab}?${query}`, { signal }),
      ),
    enabled: Boolean(revision),
    staleTime: Infinity,
  });
  const evidence = useQuery({
    queryKey: ["token-analysis", analysisId, revision, "evidence", evidenceId],
    queryFn: async ({ signal }) =>
      analysisEvidenceSchema.parse(
        await apiFetch(
          `/api/token-analysis/${analysisId}/evidence/${encodeURIComponent(evidenceId!)}?revision=${revision}`,
          { signal },
        ),
      ),
    enabled: Boolean(revision && evidenceId),
    staleTime: Infinity,
  });
  const action = useMutation({
    mutationFn: async (kind: "refresh" | "cancel" | "delete") => {
      if (kind === "refresh") {
        refreshKey.current ??= crypto.randomUUID();
        const result = analysisHandleSchema.parse(
          await apiFetch(`/api/token-analysis/${analysisId}/refresh`, {
            method: "POST",
            headers: { "idempotency-key": refreshKey.current },
          }),
        );
        router.push(result.reportUrl);
      } else if (kind === "delete") {
        await apiFetch(`/api/token-analysis/${analysisId}`, { method: "DELETE" });
        router.push("/token-analysis");
      } else await apiFetch(`/api/token-analysis/${analysisId}/cancel`, { method: "POST" });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["token-analysis", analysisId, "summary"] });
      void client.invalidateQueries({ queryKey: ["token-analysis", "history"] });
    },
  });
  function changeTab(next: typeof tab) {
    setPinned(revision ?? null);
    setTab(next);
    setView("");
    setCursor(null);
    setSeriesId("");
    setPoolId("");
    setEventType("");
    setEvidenceId(null);
  }
  if (!report)
    return (
      <>
        <ErrorNotice
          error={latest.error ?? fixed.error}
          retry={() => {
            void latest.refetch();
            void fixed.refetch();
          }}
        />
        {(latest.isPending || fixed.isFetching) && <Loading />}
      </>
    );
  return (
    <div className="space-y-5">
      <Link href="/token-analysis" className="text-sm text-primary hover:underline">
        ← Your reports
      </Link>
      <div className={box}>
        <div className="flex flex-wrap justify-between gap-3">
          <div>
            <h2 className="text-2xl font-semibold">
              {report.target.name ?? "Token analysis"}{" "}
              {report.target.symbol && <span className="text-muted-foreground">{report.target.symbol}</span>}
            </h2>
            <p className="mt-2 font-mono text-xs break-all">{report.target.address}</p>
          </div>
          <span className="text-sm">
            {report.status} · Revision {revision ?? "pending"}
          </span>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          {[
            report.target.contractType,
            report.target.issuerStatus,
            report.target.onchainIdentity,
            ...report.target.facets,
          ].map((s, i) => (
            <span className="rounded-full border border-border px-3 py-1" key={`${s}-${i}`}>
              {label(s)}
            </span>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Robinhood Chain 4663 · Block {report.anchor?.blockNumber ?? "pending"} ·{" "}
          {report.anchor?.finality ?? "unknown finality"} · {report.anchor?.blockTimestamp ?? "Awaiting chain evidence"}
        </p>
      </div>
      {(Boolean(latest.data && latest.data.dataValidity !== "valid") || report.dataValidity !== "valid") && (
        <p role="alert" className="rounded-xl border border-amber-500 p-4 text-sm">
          This report’s chain anchor was invalidated or superseded. Preserve it as historical evidence; refresh to
          collect a new canonical report.
          {latest.data?.replacementAnalysisId && (
            <Link
              className="ml-2 text-primary underline"
              href={`/token-analysis/reports/${latest.data.replacementAnalysisId}`}
            >
              Open replacement report
            </Link>
          )}
        </p>
      )}
      {pinned && latest.data?.revision !== pinned && (
        <button
          className={control}
          onClick={() => {
            setPinned(null);
            setCursor(null);
            setEvidenceId(null);
          }}
        >
          View latest revision {latest.data?.revision}
        </button>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Known applicable", `${report.coverage.known}/${report.coverage.applicable}`],
          ["Partial", report.coverage.partial],
          ["Unavailable", report.coverage.unavailable],
          ["Stale / unknown applicability", `${report.coverage.stale} / ${report.coverage.unknownApplicability}`],
        ].map(([name, value]) => (
          <div className={box} key={name}>
            <p className="text-xs text-muted-foreground">{name}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={control} disabled={action.isPending} onClick={() => action.mutate("refresh")}>
          Refresh into new report
        </button>
        {running(latest.data?.status ?? "") && (
          <button className={control} disabled={action.isPending} onClick={() => action.mutate("cancel")}>
            Stop my request
          </button>
        )}
        {revision && (
          <>
            <a className={control} href={`/api/token-analysis/${analysisId}/export?revision=${revision}&format=json`}>
              Export JSON
            </a>
            <a
              className={control}
              href={`/api/token-analysis/${analysisId}/export?revision=${revision}&format=markdown`}
            >
              Export Markdown
            </a>
            <Link
              className={control}
              href={`/agent?analysis=${analysisId}&revision=${revision}&new=analysis-${analysisId}-${revision}`}
            >
              Ask Agent / explain findings
            </Link>
          </>
        )}
        <button className={control} onClick={() => setDeleteConfirm(!deleteConfirm)}>
          Delete report
        </button>
      </div>
      {deleteConfirm && (
        <div className={`${box} flex flex-wrap items-center gap-3`} role="alert">
          <p className="text-sm">Remove this report from your private history?</p>
          <button
            className={`${control} text-destructive`}
            disabled={action.isPending}
            onClick={() => action.mutate("delete")}
          >
            Delete my report
          </button>
          <button className={control} onClick={() => setDeleteConfirm(false)}>
            Keep report
          </button>
        </div>
      )}
      <ErrorNotice error={action.error ?? latest.error ?? fixed.error} />
      <details className={box}>
        <summary className="cursor-pointer text-sm">Collection progress and source cutoff</summary>
        <p className="my-2 text-xs">
          {report.sourceCutoff.oldest ?? "unknown"} — {report.sourceCutoff.newest ?? "unknown"}
        </p>
        <div className="grid gap-2 sm:grid-cols-3">
          {report.modules.map((m) => (
            <p className="text-xs" key={m.moduleId}>
              {label(m.moduleId)} · {m.status} · {m.coverage.known}/{m.coverage.applicable}
              {m.reasonCode ? ` · ${label(m.reasonCode)}` : ""}
            </p>
          ))}
        </div>
      </details>
      <nav aria-label="Report sections" className="flex gap-1 overflow-x-auto border-b border-border">
        {analysisSectionIds.map((s) => (
          <button
            key={s}
            aria-current={tab === s ? "page" : undefined}
            className={`border-b-2 px-4 py-3 text-sm whitespace-nowrap capitalize ${tab === s ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}
            onClick={() => changeTab(s)}
          >
            {s}
          </button>
        ))}
      </nav>
      {tab === "markets" && (
        <div className="flex flex-wrap gap-2">
          {["prices", "series", "indicators", "pools", "depth"].map((v) => (
            <button
              key={v}
              className={`${control} ${(view || "prices") === v ? "border-primary" : ""}`}
              onClick={() => {
                setView(v);
                setCursor(null);
                setSeriesId("");
                setPoolId("");
              }}
            >
              {label(v)}
            </button>
          ))}
        </div>
      )}
      {tab === "holders" && (
        <div className="flex gap-2">
          {["balances", "classes", "flows"].map((v) => (
            <button
              key={v}
              className={control}
              onClick={() => {
                setView(v);
                setCursor(null);
              }}
            >
              {label(v)}
            </button>
          ))}
        </div>
      )}
      {tab === "activity" && (
        <label className="text-sm">
          Event type{" "}
          <select
            className={control}
            value={eventType}
            onChange={(e) => {
              setEventType(e.target.value);
              setCursor(null);
            }}
          >
            <option value="">All observed events</option>
            {analysisEventTypes.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
      )}
      {tab === "overview" && (
        <details className={box}>
          <summary className="cursor-pointer text-sm">Compare with a saved revision</summary>
          <div className="mt-3 flex flex-wrap gap-2">
            <input
              aria-label="Previous report ID"
              className={control}
              placeholder="Previous report UUID"
              value={previousId}
              onChange={(e) => {
                setPreviousId(e.target.value);
                setComparison(false);
              }}
            />
            <input
              aria-label="Previous revision"
              type="number"
              min="1"
              className={`${control} w-24`}
              value={previousRevision}
              onChange={(e) => {
                setPreviousRevision(Number(e.target.value));
                setComparison(false);
              }}
            />
            <button
              className={control}
              disabled={!z.string().uuid().safeParse(previousId).success}
              onClick={() => {
                setComparison(true);
                setCursor(null);
              }}
            >
              Compare evidence
            </button>
          </div>
        </details>
      )}
      <ErrorNotice error={section.error} retry={() => void section.refetch()} />
      {revision && section.isPending && <Loading />}
      {!revision && (
        <p className={box}>The worker is preparing the first revision. This page updates as evidence arrives.</p>
      )}
      {section.data && (
        <>
          <div className="space-y-3">
            {section.data.findings.map((f) => (
              <article className={box} key={f.id}>
                <p className="text-xs tracking-wide text-muted-foreground uppercase">
                  {f.severity} · {label(f.confidence)} · {f.lifecycle}
                </p>
                <h3 className="mt-1 font-semibold">{f.title}</h3>
                <p className="mt-2 text-sm">{f.explanation}</p>
                <p className="mt-1 text-sm text-muted-foreground">{f.consequence}</p>
                <p className="mt-2 text-xs">{f.conditions.join(" · ")}</p>
                <EvidenceButtons ids={f.evidenceIds} select={setEvidenceId} />
              </article>
            ))}
          </div>
          <div className="space-y-2">
            {section.data.metrics.map((m) => (
              <Metric key={m.id} metric={m} select={setEvidenceId} />
            ))}
          </div>
          {groupSeriesRows(section.data.rows).map((r, i) => (
            <Row
              key={`${r.kind}-${i}`}
              row={r}
              select={setEvidenceId}
              chooseSeries={(id) => {
                setSeriesId(id);
                setCursor(null);
              }}
            />
          ))}
          {section.data.evidence.map((e) => (
            <button key={e.id} className={`${box} block w-full text-left text-sm`} onClick={() => setEvidenceId(e.id)}>
              {e.provider} · {e.sourceKind}
              <span className="mt-1 block text-xs break-all text-muted-foreground">
                {e.sourceAsOf ?? "Source time unknown"} · {e.id}
              </span>
            </button>
          ))}
          {section.data.comparison.map((c) => (
            <div key={c.metricId} className={`${box} text-sm`}>
              <strong>{label(c.metricId)}</strong>
              <p>{c.comparable ? `${printable(c.previous)} → ${printable(c.current)}` : c.reason}</p>
            </div>
          ))}
          {!section.data.metrics.length &&
            !section.data.rows.length &&
            !section.data.evidence.length &&
            !section.data.findings.length && (
              <p className={box}>
                No observations in this revision for this selection. Coverage gaps remain explicit in the module
                metrics.
              </p>
            )}
          <div className="flex gap-2">
            {cursor && (
              <button className={control} onClick={() => setCursor(null)}>
                First page
              </button>
            )}
            {section.data.nextCursor && (
              <button className={control} onClick={() => setCursor(section.data.nextCursor)}>
                Next page
              </button>
            )}
          </div>
        </>
      )}
      {evidenceId && (
        <aside className={`${box} space-y-2`} aria-label="Evidence detail">
          <div className="flex justify-between gap-2">
            <h3 className="font-semibold">Evidence</h3>
            <button className={control} onClick={() => setEvidenceId(null)}>
              Close
            </button>
          </div>
          <ErrorNotice error={evidence.error} />
          {evidence.isPending && <Loading />}
          {evidence.data && (
            <>
              <p className="text-sm">
                {evidence.data.provider} · {evidence.data.sourceKind} · {evidence.data.scope}
              </p>
              <p className="text-xs">
                Source: {evidence.data.sourceAsOf ?? "unknown"} · Retrieved: {evidence.data.observedAt}
              </p>
              <p className="text-xs">
                {evidence.data.coverage.policy} · {evidence.data.coverage.observations} observations ·{" "}
                {evidence.data.coverage.complete ? "complete scoped coverage" : "partial coverage"}
              </p>
              <p className="font-mono text-xs break-all">
                Payload SHA-256: {evidence.data.payloadHash}
                <br />
                Normalized SHA-256: {evidence.data.normalizedHash}
                <br />
                Chain: {evidence.data.chainId ?? "offchain"} · Block: {evidence.data.blockNumber ?? "—"} /{" "}
                {evidence.data.blockHash ?? "—"}
              </p>
              <p className="text-xs">
                {evidence.data.licensePolicyId} ·{" "}
                {evidence.data.exportAllowed ? "Export permitted" : "Raw data export restricted"} ·{" "}
                {evidence.data.originalEvidenceExpired
                  ? "Original body unavailable or expired; saved derivations preserved"
                  : "Original evidence retained"}
              </p>
              {evidence.data.excerpt && (
                <blockquote className="border-l-2 border-border pl-3 text-sm">{evidence.data.excerpt}</blockquote>
              )}
              {evidence.data.sourceUrl && (
                <a
                  className="text-sm text-primary underline"
                  href={evidence.data.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open public source
                </a>
              )}
            </>
          )}
        </aside>
      )}
      <p className="text-xs break-all text-muted-foreground">
        Saved snapshot SHA-256: {report.snapshotHash ?? "pending"}. Availability and coverage describe evidence; they
        are not a token safety rating.
      </p>
    </div>
  );
}
function EvidenceButtons({ ids, select }: { ids: string[]; select: (id: string) => void }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {ids.map((id, i) => (
        <button key={id} className="text-xs text-primary underline" onClick={() => select(id)}>
          Source {i + 1}
        </button>
      ))}
    </div>
  );
}
function Metric({ metric: m, select }: { metric: AnalysisMetric; select: (id: string) => void }) {
  return (
    <details className={box}>
      <summary className="flex cursor-pointer flex-wrap justify-between gap-2 text-sm">
        <span>{label(m.id)}</span>
        <span className="max-w-full font-mono break-all">
          {"value" in m ? printable(m.value) : label(m.reasonCode)}{" "}
          <span className="font-sans text-xs text-muted-foreground">
            {"value" in m ? m.unit : ""} · {label(m.availability)}
          </span>
        </span>
      </summary>
      <div className="mt-3 space-y-1 text-xs text-muted-foreground">
        <p>
          Basis: {m.basis} · {m.applicability} · {m.freshness}
        </p>
        <p>
          As of: {m.asOf ?? "unknown"} · Formula: {m.formulaId} v{m.formulaVersion}
        </p>
        <p>{m.qualityFlags.join(" · ")}</p>
        {m.availability === "partial" && (
          <p>
            {label(m.reasonCode)} · {m.coverage.policy}
          </p>
        )}
        <EvidenceButtons ids={m.evidenceIds} select={select} />
      </div>
    </details>
  );
}
function Row({
  row: r,
  select,
  chooseSeries,
}: {
  row: AnalysisRow;
  select: (id: string) => void;
  chooseSeries: (id: string) => void;
}) {
  if (r.kind === "series")
    return (
      <div className={box}>
        <button className="text-sm text-primary underline" onClick={() => chooseSeries(r.id)}>
          {r.provider} · {r.currency} · {label(r.semantics)}
        </button>
        <p className="my-2 text-xs text-muted-foreground">
          {r.coverage.policy} · {r.coverage.observations} total observations · {r.candles.length} bars on this page
        </p>
        {r.candles.length > 1 ? (
          <AnalysisChart series={r} />
        ) : (
          r.candles.map((c) => (
            <p className="text-xs" key={c.timestamp}>
              {c.timestamp} · O {c.open} / H {c.high ?? "unavailable"} / L {c.low ?? "unavailable"} / C {c.close} ·
              volume {c.volume ?? "unavailable"}
            </p>
          ))
        )}
        <EvidenceButtons ids={r.evidenceIds} select={select} />
      </div>
    );
  let title: string, values: [string, string][];
  switch (r.kind) {
    case "trade":
      title = `${r.side} · ${r.timestamp}`;
      values = [
        ["Pool", r.poolId],
        ["Token quantity", r.tokenQuantity],
        ["Quote quantity", r.quoteQuantity],
        ["Price in quote currency", `${r.priceQuote} ${r.quoteCurrency}`],
        ["Transaction", r.transactionHash],
      ];
      break;
    case "fund":
      title = `Fund snapshot · ${r.asOf}`;
      values = [
        ["Objective", r.objective ?? "unknown"],
        ["NAV", `${r.nav ?? "unknown"} ${r.currency}`],
        ["AUM", `${r.aum ?? "unknown"} ${r.currency}`],
        ["Holdings on this page", r.holdings.map((h) => `${h.name}: ${h.weightPct}%`).join("; ")],
      ];
      break;
    case "launch":
      title = `Launch attestation · ${r.visibility}`;
      values = [
        ["Strategy", r.strategy],
        ["Strategy code hash", r.strategyCodeHash],
        ["Fee splitter", r.feeSplitter],
        ["Beneficiary vault", r.beneficiaryVault],
        ["Pool", r.poolId ?? "unknown"],
        ["Raw launch supply", r.supplyRaw],
        ["Fee / spacing / initial tick", `${r.feePips} / ${r.tickSpacing} / ${r.initialTick}`],
        [
          "Fee splits",
          r.feeSplits
            .map((f) => `${f.recipient}: native ${f.nativeBps} bps, token ${f.tokenBps} bps, callback ${f.useCallback}`)
            .join("; "),
        ],
        ["Receipt", `${r.transactionHash} / block ${r.receiptBlockNumber}`],
      ];
      break;
    case "holder":
      title = r.address;
      values = [
        ["Raw balance", r.balanceRaw],
        ["Supply share", r.sharePct === null ? "unknown" : `${r.sharePct}%`],
        ["Classification", `${r.classification} (${r.confidence})`],
        ["Block", r.blockNumber],
      ];
      break;
    case "event":
      title = r.label;
      values = [
        ["Type / time", `${r.eventType} · ${r.timestamp}`],
        ["From", r.from ?? "—"],
        ["To", r.to ?? "—"],
        ["Raw amount", r.amountRaw ?? "—"],
        ["Transaction / log", `${r.transactionHash} / ${r.logIndex}`],
        ["Block", `${r.blockNumber} · ${r.canonical ? "canonical" : "invalidated"}`],
      ];
      break;
    case "pool":
      title = `${r.protocol} · ${r.poolType}`;
      values = [
        ["Pool", r.address],
        ["Binding", r.verified ? "verified onchain" : "provider reported"],
        ["Price USD", r.priceUsd ?? "unavailable"],
        ["Liquidity USD", r.liquidityUsd ?? "unavailable"],
        ["Volume 24h USD", r.volume24hUsd ?? "unavailable"],
        ["Conditions", r.qualityFlags.join(" · ")],
      ];
      break;
    case "depth":
      title = `${r.side} · $${r.notionalUsd} · ${label(r.quoteType)}`;
      values = [
        ["Pool", r.poolId],
        ["Input / output", `${r.inputQuantity} / ${r.outputQuantity}`],
        ["Effective USD price", r.effectivePriceUsd],
        ["Price impact", r.impactPct === null ? "unavailable" : `${r.impactPct}%`],
        ["Conditions", r.conditions.join(" · ")],
      ];
      break;
    case "relation":
      title = label(r.relationship);
      values = [
        ["From", r.from],
        ["To", r.to],
        ["Binding", r.verified ? "verified" : "unverified"],
        ["Code hash", r.codeHash ?? "unknown"],
      ];
      break;
    case "document":
      title = r.title;
      values = [
        ["Type", label(r.documentType)],
        ["Publisher", r.publisher],
        ["Published", r.publishedAt ?? "unknown"],
        ["Binding", r.verifiedBinding ? "reviewed" : "unverified"],
        ["Content hash", r.contentHash],
      ];
      break;
    case "corporate_action":
      title = `${r.type} · ${r.status ?? "unknown status"}`;
      values = [
        ["Process date", r.processDate ?? "not scheduled"],
        ["Raw type", r.rawType],
        ...r.details.map((d): [string, string] => [d.field, d.value]),
      ];
      break;
  }
  return (
    <article className={`${box} space-y-2`}>
      <h3 className="text-sm font-medium break-all">{title}</h3>
      <dl className="grid gap-2 text-xs sm:grid-cols-2">
        {values.map(([k, v]) => (
          <div key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="break-all">{v}</dd>
          </div>
        ))}
      </dl>
      {r.kind === "document" && (
        <a className="text-xs text-primary underline" href={r.url} target="_blank" rel="noreferrer">
          Read source
        </a>
      )}
      <EvidenceButtons ids={r.evidenceIds} select={select} />
    </article>
  );
}
function groupSeriesRows(rows: AnalysisRow[]): AnalysisRow[] {
  const grouped = new Map<string, Extract<AnalysisRow, { kind: "series" }>>();
  const output: AnalysisRow[] = [];
  for (const r of rows) {
    if (r.kind !== "series") {
      output.push(r);
      continue;
    }
    const previous = grouped.get(r.id);
    if (previous) previous.candles.push(...r.candles);
    else {
      const copy = { ...r, candles: [...r.candles] };
      grouped.set(r.id, copy);
      output.push(copy);
    }
  }
  return output;
}
export function TokenAnalysisArtifact({ report: original }: { report: AnalysisSummary }) {
  const progress = useQuery({
    queryKey: ["token-analysis", original.analysisId, "summary"],
    queryFn: async ({ signal }) =>
      analysisSummarySchema.parse(await apiFetch(`/api/token-analysis/${original.analysisId}`, { signal })),
    enabled: running(original.status),
    refetchInterval: (q) =>
      running(q.state.data?.status ?? original.status) ? (q.state.data?.pollAfterMs ?? original.pollAfterMs) : false,
    refetchIntervalInBackground: false,
  });
  const report = running(original.status) ? (progress.data ?? original) : original;
  return (
    <Link href={report.reportUrl} className={`${box} block space-y-2`}>
      <p className="font-semibold">Token analysis · {report.target.symbol ?? report.target.address.slice(0, 12)}</p>
      <p className="text-sm">
        {report.status} · Revision {report.revision ?? "pending"} · {report.coverage.known}/{report.coverage.applicable}{" "}
        metrics known
      </p>
      {report.findings.slice(0, 2).map((f) => (
        <p key={f.id} className="text-xs">
          {f.severity} · {f.title}
        </p>
      ))}
      <p className="text-sm text-primary">Open private report →</p>
    </Link>
  );
}
function Loading() {
  return (
    <div role="status" className={`${box} animate-pulse text-sm text-muted-foreground`}>
      Loading report evidence…
    </div>
  );
}
function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  return error ? (
    <div role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm">
      <p>{error instanceof Error ? error.message : "The request could not be completed."}</p>
      {retry && (
        <button className="mt-2 text-primary underline" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  ) : null;
}
