"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Play, Plus, RefreshCw, X } from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useRef, useState } from "react";
import type { Scan, ScanFilter, ScannerFilterSpec, ScanResult } from "@robinhood-agent/robinhood";
import { scannerFilterIssue } from "@robinhood-agent/robinhood/scanner-filters";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { type ApiClientError, apiFetch, apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";

type FilterDraft = Omit<ScanFilter, "values"> & { id: number; value: string };

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const percentFormat = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 4 });
const resultsPageSize = 25;

function prepareFilter({ filter_type, predicate, interval, length, plot, value }: FilterDraft, spec?: ScannerFilterSpec): ScanFilter {
  const trimmed = value.trim();
  return {
    filter_type, predicate, interval, length, plot,
    values: spec?.options.includes(trimmed) ? [trimmed] : trimmed.split(",").map((part) => part.trim()),
  };
}

function displayCell(column: string, row: ScanResult["results"][number]) {
  const raw = Object.hasOwn(row.columns, column) ? row.columns[column] : undefined;
  const value = raw?.trim();
  if (column === "Symbol") return value || row.ticker || "—";
  if (!value) return "—";
  const number = Number(value);
  if (column === "Name" || !Number.isFinite(number)) return value;
  return (column.includes("%") ? percentFormat : numberFormat).format(number);
}

function Criterion({
  entry, spec, issue, disabled, update, remove,
}: {
  entry: FilterDraft;
  spec: ScannerFilterSpec | undefined;
  issue: string | undefined;
  disabled: boolean;
  update: (patch: Partial<FilterDraft>) => void;
  remove: () => void;
}) {
  const optionsId = useId();
  if (!spec) return <div className="flex items-center justify-between">
    <p className="text-sm">This criterion is no longer available.</p>
    <Button type="button" variant="ghost" onClick={remove} disabled={disabled}>Remove</Button>
  </div>;

  return (
    <fieldset className="subtle-surface space-y-2 p-3" disabled={disabled}>
      <legend className="text-sm font-medium">{spec.display_name}</legend>
      <div className="flex flex-wrap items-center gap-2">
        <select className="inline-form-input" aria-label={`${spec.display_name} predicate`}
          value={entry.predicate} onChange={(event) => update({ predicate: event.target.value })}>
          {spec.supported_predicates.map((predicate) => <option key={predicate}>{predicate}</option>)}
        </select>
        <Input className="min-w-28 flex-1" aria-label={`${spec.display_name} values`}
          value={entry.value} list={spec.options.length ? optionsId : undefined}
          aria-invalid={issue && entry.value ? true : undefined}
          aria-describedby={issue && entry.value ? `${optionsId}-issue` : undefined}
          placeholder={spec.unit_type === "PERCENTAGE" ? "0.05 = 5%" : "Value(s), comma-separated"}
          onChange={(event) => update({ value: event.target.value })} />
        {spec.options.length > 0 && (
          <datalist id={optionsId}>{spec.options.map((option) => <option value={option} key={option} />)}</datalist>
        )}
        <Button type="button" variant="ghost" size="icon-sm" onClick={remove} aria-label={`Remove ${spec.display_name}`}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {spec.supported_intervals.length > 0 && (
          <select className="inline-form-input" aria-label={`${spec.display_name} interval`}
            value={entry.interval ?? ""} onChange={(event) => update({ interval: event.target.value || undefined })}>
            <option value="">Default interval</option>
            {spec.supported_intervals.map((value) => <option key={value}>{value}</option>)}
          </select>
        )}
        {spec.supported_lengths.length > 0 && (
          <select className="inline-form-input" aria-label={`${spec.display_name} lookback`}
            value={entry.length ?? ""} onChange={(event) => update({ length: Number(event.target.value) || undefined })}>
            <option value="">Default lookback</option>
            {spec.supported_lengths.map((value) => <option key={value}>{value}</option>)}
          </select>
        )}
        {spec.supported_plots.length > 0 && (
          <select className="inline-form-input" aria-label={`${spec.display_name} price field`}
            value={entry.plot ?? ""} onChange={(event) => update({ plot: event.target.value || undefined })}>
            <option value="">Default price field</option>
            {spec.supported_plots.map((value) => <option key={value}>{value}</option>)}
          </select>
        )}
      </div>
      {issue && entry.value && <p id={`${optionsId}-issue`} className="text-destructive text-sm">{issue}</p>}
    </fieldset>
  );
}

export function ScansView() {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filters, setFilters] = useState<FilterDraft[]>([]);
  const [lastResult, setResult] = useState<ScanResult | null>(null);
  const [message, setMessage] = useState<string>();
  const [newName, setNewName] = useState("");
  const [page, setPage] = useState(0);
  const nextFilterId = useRef(0);
  const submitting = useRef(false);

  const scansQuery = useApiQuery<{ scans: Scan[] }>(queryKeys.scans, "/api/scans", { staleTime: 30_000 });
  const specsQuery = useApiQuery<{ filterSpecs: ScannerFilterSpec[] }>(
    [...queryKeys.scans, "filter-specs"], "/api/scans?view=filter-specs",
    { enabled: scansQuery.isSuccess, staleTime: 300_000 },
  );
  const scans = scansQuery.data?.scans ?? [];
  const selected = scansQuery.isSuccess ? scans.find((scan) => scan.id === selectedId) : undefined;
  const result = selected && lastResult?.scan_id === selected.id ? lastResult : null;
  const specs = useMemo(() => new Map(specsQuery.data?.filterSpecs.map((spec) => [spec.filter_type, spec])), [specsQuery.data]);
  const offset = page * resultsPageSize;
  const returned = result?.results.length ?? 0;
  const lastPage = Math.max(0, Math.ceil(returned / resultsPageSize) - 1);
  const rows = result?.results.slice(offset, offset + resultsPageSize) ?? [];
  const columns = useMemo(() => {
    const names = new Set(["Symbol"]);
    for (const row of result?.results ?? []) {
      for (const name of Object.keys(row.columns)) names.add(name);
    }
    return [...names];
  }, [result]);
  const criteria = useMemo(() => filters.map((draft) => {
    const spec = specs.get(draft.filter_type);
    const input = prepareFilter(draft, spec);
    return { input, spec, issue: scannerFilterIssue(input, spec), draft };
  }), [filters, specs]);

  const createMutation = useApiMutation<{ scan: Scan }, { name: string; filters: ScanFilter[] }>("/api/scans", "POST", {
    invalidates: [],
    onSuccess: async ({ scan }) => {
      setNewName("");
      setFilters([]);
      setSelectedId(scan.id);
      setResult(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.scans, exact: true });
    },
    onError: async (error) => {
      setMessage(apiErrorMessage(error, "Unable to create this scan."));
      await queryClient.invalidateQueries({ queryKey: queryKeys.scans, exact: true });
    },
    onSettled: () => { submitting.current = false; },
  });

  const runMutation = useMutation<{ result: ScanResult }, ApiClientError, string>({
    mutationFn: (scanId) => apiFetch<{ result: ScanResult }>(`/api/scans/${encodeURIComponent(scanId)}/run`, { method: "POST" }),
    onSuccess: ({ result }) => {
      setResult(result);
      setPage(0);
    },
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to run this scan.")),
    onSettled: () => { submitting.current = false; },
  });

  const busy = createMutation.isPending || runMutation.isPending;
  const workspaceDisabled = busy || !scansQuery.isSuccess;
  const createDisabled = workspaceDisabled || !newName.trim() || (filters.length > 0 && !specsQuery.isSuccess)
    || criteria.some(({ issue }) => issue !== undefined);

  function create() {
    if (createDisabled || submitting.current) return;
    submitting.current = true;
    setMessage(undefined);
    createMutation.mutate({
      name: newName.trim(),
      filters: criteria.map(({ input }) => input),
    });
  }

  function run() {
    if (!selected || workspaceDisabled || submitting.current) return;
    submitting.current = true;
    setResult(null);
    setMessage(undefined);
    runMutation.mutate(selected.id);
  }

  return (
    <div className="section-stack">
      {message && <p className="inline-notice" role="alert">{message}</p>}
      <div className="two-column">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              Saved scans
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Refresh saved scans"
                disabled={scansQuery.isFetching || busy} onClick={() => void scansQuery.refetch()}>
                <RefreshCw className="size-4" />
              </Button>
            </CardTitle>
            <CardDescription>Run a scan with its saved Robinhood criteria.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {scansQuery.isError ? (
              <p className="text-muted-foreground text-sm" role="alert">
                {apiErrorMessage(scansQuery.error, "Unable to load saved scans.")}
                {["mcp_auth_required", "robinhood_disconnected", "robinhood_authorization_expired"].includes(scansQuery.error.code)
                  && <> <Link className="underline" href="/connections">Open Connections</Link></>}
              </p>
            ) : scansQuery.isPending ? (
              <p className="text-muted-foreground text-sm">Loading scans…</p>
            ) : scans.length === 0 ? (
              <p className="text-muted-foreground text-sm">No saved scans yet.</p>
            ) : (
              <div className="space-y-1">
                {scans.map((scan) => (
                  <button
                    key={scan.id}
                    className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left text-sm ${selected?.id === scan.id ? "border-primary/35 bg-primary/[0.08] text-foreground" : "border-border/50 bg-card/25 text-foreground/85"}`}
                    type="button"
                    aria-pressed={selected?.id === scan.id}
                    disabled={busy}
                    onClick={() => {
                      if (selectedId !== scan.id) setResult(null);
                      setSelectedId(scan.id);
                      setMessage(undefined);
                    }}
                  >
                    <span className="font-medium">{scan.name}</span>
                  </button>
                ))}
              </div>
            )}
            <Button type="button" className="w-full" onClick={run} disabled={workspaceDisabled || !selected}>
              <Play className="size-4" />
              {runMutation.isPending ? "Running…" : "Run saved scan"}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>New scan</CardTitle>
            <CardDescription>Add optional criteria to create a new scan without changing your existing scans.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); create(); }}>
              <Input aria-label="New scan name" value={newName} maxLength={120} disabled={workspaceDisabled}
                onChange={(event) => setNewName(event.target.value)} placeholder="New scan name…" />
              {specsQuery.isError ? (
                <div className="space-y-2">
                  <p className="text-muted-foreground text-sm" role="alert">
                    {apiErrorMessage(specsQuery.error, "Unable to load scan criteria.")}
                  </p>
                  <Button type="button" variant="ghost" onClick={() => void specsQuery.refetch()} disabled={workspaceDisabled}>
                    Retry criteria
                  </Button>
                </div>
              ) : specsQuery.isPending && scansQuery.isSuccess ? (
                <p className="text-muted-foreground text-sm">Loading scan criteria…</p>
              ) : specsQuery.isSuccess && (
                specs.size === 0 ? (
                  <p className="text-muted-foreground text-sm">Robinhood did not provide any criteria.</p>
                ) : (
                  <select className="inline-form-input" aria-label="Add criterion" value=""
                    disabled={workspaceDisabled || filters.length >= 40} onChange={(event) => {
                      const spec = specs.get(event.target.value);
                      const predicate = spec?.supported_predicates[0];
                      if (!spec || !predicate) return;
                      const id = nextFilterId.current++;
                      setFilters((current) => [...current, { id, filter_type: spec.filter_type, predicate, value: "" }]);
                    }}>
                    <option value="">Add criterion…</option>
                    {Array.from(specs.values(), (spec) => spec.supported_predicates.length > 0 && (
                      <option key={spec.filter_type} value={spec.filter_type}>{spec.display_name}</option>
                    ))}
                  </select>
                )
              )}
              {criteria.map(({ draft: entry, spec, issue }) => (
                <Criterion key={entry.id} entry={entry} spec={spec} issue={issue} disabled={workspaceDisabled}
                  update={(patch) => setFilters((current) => current.map((value) => value.id === entry.id ? { ...value, ...patch } : value))}
                  remove={() => setFilters((current) => current.filter((value) => value.id !== entry.id))} />
              ))}
              {!filters.length && (
                <p className="text-muted-foreground text-sm">Without criteria, Robinhood uses its default scan preset.</p>
              )}
              <Button type="submit" disabled={createDisabled} className="w-full">
                <Plus className="size-4" />
                {createMutation.isPending ? "Creating…" : "Create scan"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{result ? `${result.scan_title} results` : "Results"}</CardTitle>
          <CardDescription aria-live="polite">
            {!result
              ? "Run a scan to see matching instruments."
              : rows.length > 0
                ? `Showing ${numberFormat.format(offset + 1)}–${numberFormat.format(offset + rows.length)} of ${numberFormat.format(returned)} returned${result.total_items !== returned ? ` (${numberFormat.format(result.total_items)} matches reported by Robinhood)` : ""}.`
                : `${numberFormat.format(result.total_items)} matches reported by Robinhood.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {runMutation.isPending ? (
            <p className="text-muted-foreground text-sm" role="status">Running scan…</p>
          ) : result ? (
            rows.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {result.total_items === 0 ? "No instruments matched this scan." : "Robinhood did not return rows for these matches."}
              </p>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="financial-table">
                    <thead><tr>
                      {columns.map((column) => <th scope="col" key={column}>{column}</th>)}
                    </tr></thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.instrument_id}>
                          {columns.map((column) => (
                            <td key={column} className="tabular">{displayCell(column, row)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {returned > resultsPageSize && (
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="secondary" disabled={page === 0}
                      onClick={() => setPage((current) => Math.max(current - 1, 0))}>Previous page</Button>
                    <Button type="button" size="sm" variant="secondary" disabled={page >= lastPage}
                      onClick={() => setPage((current) => Math.min(current + 1, lastPage))}>Next page</Button>
                  </div>
                )}
              </>
            )
          ) : (
            <p className="text-muted-foreground text-sm">No results yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
