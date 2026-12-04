"use client";

import Link from "next/link";
import { useState } from "react";
import {
  equityScreenSchema,
  type EquityCoverageTier,
  type EquitySavedScreen,
  type EquityScreen,
  type EquitySecurityType,
  type EquityUniversePage,
  type ResearchEnvelope,
} from "@robinhood-agent/shared";
import { ResearchCoverageBadge } from "@/components/research/research-badge";
import { Button } from "@/components/ui/button";
import { formatResearchValue } from "@/lib/equity-research-format";

const coverageOptions: Array<[EquityCoverageTier, string]> = [
  ["full", "Full"],
  ["fundamentals_partial", "Fundamentals partial"],
  ["filings_only", "Filings only"],
  ["fund", "Fund"],
  ["market_only", "Market only"],
  ["unsupported", "Unsupported"],
];

const securityTypeOptions: Array<[EquitySecurityType, string]> = [
  ["common_stock", "Common stock"],
  ["preferred_stock", "Preferred stock"],
  ["adr", "ADR"],
  ["etf", "ETF"],
  ["fund", "Fund"],
  ["unit", "Unit"],
  ["private", "Private"],
  ["other", "Other"],
];

const sectorOptions = [
  "Agriculture, forestry & fishing",
  "Mining",
  "Construction",
  "Manufacturing",
  "Transportation, communications & utilities",
  "Wholesale trade",
  "Retail trade",
  "Finance, insurance & real estate",
  "Services",
  "Public administration",
  "Nonclassifiable establishments",
] as const;

type FilterDraft = {
  coverage: EquityCoverageTier[];
  securityTypes: EquitySecurityType[];
  sectors: string[];
  marketCapMin: string;
  marketCapMax: string;
  revenueGrowthTtmMin: string;
  operatingMarginMin: string;
  fcfYieldMin: string;
  debtToEquityMax: string;
  tokenLiquidityUsdMin: string;
  maxDataAgeHours: string;
  includeUnknown: boolean;
  sortField: EquityScreen["sort"]["field"];
  sortDirection: EquityScreen["sort"]["direction"];
};

type NumericFilterKey =
  | "marketCapMin"
  | "marketCapMax"
  | "revenueGrowthTtmMin"
  | "operatingMarginMin"
  | "fcfYieldMin"
  | "debtToEquityMax"
  | "tokenLiquidityUsdMin"
  | "maxDataAgeHours";

const numericFilters: Array<[string, NumericFilterKey]> = [
  ["Minimum market cap", "marketCapMin"],
  ["Maximum market cap", "marketCapMax"],
  ["Minimum revenue growth", "revenueGrowthTtmMin"],
  ["Minimum operating margin", "operatingMarginMin"],
  ["Minimum FCF yield", "fcfYieldMin"],
  ["Maximum debt / equity", "debtToEquityMax"],
  ["Minimum DEX liquidity USD", "tokenLiquidityUsdMin"],
  ["Maximum data age (hours)", "maxDataAgeHours"],
];

function draftFor(screen: EquityScreen): FilterDraft {
  return {
    coverage: [...(screen.filters.coverage ?? [])],
    securityTypes: [...(screen.filters.securityTypes ?? [])],
    sectors: [...(screen.filters.sectors ?? [])],
    marketCapMin: screen.filters.marketCapMin ?? "",
    marketCapMax: screen.filters.marketCapMax ?? "",
    revenueGrowthTtmMin: screen.filters.revenueGrowthTtmMin ?? "",
    operatingMarginMin: screen.filters.operatingMarginMin ?? "",
    fcfYieldMin: screen.filters.fcfYieldMin ?? "",
    debtToEquityMax: screen.filters.debtToEquityMax ?? "",
    tokenLiquidityUsdMin: screen.filters.tokenLiquidityUsdMin ?? "",
    maxDataAgeHours: screen.filters.maxDataAgeHours?.toString() ?? "",
    includeUnknown: screen.filters.includeUnknown,
    sortField: screen.sort.field,
    sortDirection: screen.sort.direction,
  };
}

function screenFor(draft: FilterDraft, maxResults: number): EquityScreen {
  return equityScreenSchema.parse({
    filters: {
      ...(draft.coverage.length ? { coverage: draft.coverage } : {}),
      ...(draft.securityTypes.length ? { securityTypes: draft.securityTypes } : {}),
      ...(draft.sectors.length ? { sectors: draft.sectors } : {}),
      ...(draft.marketCapMin ? { marketCapMin: draft.marketCapMin } : {}),
      ...(draft.marketCapMax ? { marketCapMax: draft.marketCapMax } : {}),
      ...(draft.revenueGrowthTtmMin ? { revenueGrowthTtmMin: draft.revenueGrowthTtmMin } : {}),
      ...(draft.operatingMarginMin ? { operatingMarginMin: draft.operatingMarginMin } : {}),
      ...(draft.fcfYieldMin ? { fcfYieldMin: draft.fcfYieldMin } : {}),
      ...(draft.debtToEquityMax ? { debtToEquityMax: draft.debtToEquityMax } : {}),
      ...(draft.tokenLiquidityUsdMin ? { tokenLiquidityUsdMin: draft.tokenLiquidityUsdMin } : {}),
      ...(draft.maxDataAgeHours ? { maxDataAgeHours: Number(draft.maxDataAgeHours) } : {}),
      includeUnknown: draft.includeUnknown,
    },
    sort: { field: draft.sortField, direction: draft.sortDirection },
    limit: Math.min(50, maxResults),
  });
}

function toggleValue<T extends string>(current: readonly T[], value: T): T[] {
  return current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value];
}

async function fetchScreen(screen: EquityScreen): Promise<EquityUniversePage> {
  const response = await fetch("/api/equity-research/screen", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(screen),
  });
  const payload = (await response.json()) as
    | ResearchEnvelope<EquityUniversePage>
    | {
        error?: string | { message?: string };
      };
  if (!response.ok || !("data" in payload)) {
    const error = "error" in payload ? payload.error : undefined;
    throw new Error(typeof error === "string" ? error : (error?.message ?? "Screen failed"));
  }
  return payload.data;
}

export function ResearchScreener({
  initialPage,
  savedScreens,
  initialScreen,
  maxResults,
}: {
  initialPage: EquityUniversePage;
  savedScreens: EquitySavedScreen[];
  initialScreen: EquityScreen;
  maxResults: number;
}) {
  const [draft, setDraft] = useState(() => draftFor(initialScreen));
  const [{ screen, page }, setResult] = useState({ screen: initialScreen, page: initialPage });
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveName, setSaveName] = useState("");
  const [screens, setScreens] = useState(savedScreens);
  const rows = page.items;

  async function run(saved?: EquityScreen, cursor?: string) {
    setRunning(true);
    setError(null);
    try {
      const nextScreen = saved ?? screenFor(draft, maxResults);
      const applied = {
        filters: nextScreen.filters,
        sort: nextScreen.sort,
        limit: Math.min(nextScreen.limit, maxResults),
      };
      const nextPage = await fetchScreen(cursor ? { ...applied, cursor } : applied);
      setResult({ screen: applied, page: nextPage });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Screen failed");
    } finally {
      setRunning(false);
    }
  }

  async function save() {
    if (!saveName.trim()) return;
    setError(null);
    try {
      const screen = screenFor(draft, maxResults);
      const response = await fetch("/api/equity-research/saved-screens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: saveName, screen }),
      });
      if (!response.ok) throw new Error("The screen could not be saved.");
      const { id } = (await response.json()) as { id: string };
      setScreens((current) => [
        {
          id,
          name: saveName.trim(),
          screen,
          updatedAt: new Date().toISOString(),
        },
        ...current.filter((item) => item.id !== id),
      ]);
      setSaveName("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The screen could not be saved.");
    }
  }

  async function updateSaved(saved: EquitySavedScreen) {
    setError(null);
    try {
      const screen = screenFor(draft, maxResults);
      const response = await fetch(`/api/equity-research/saved-screens/${saved.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: saved.name, screen }),
      });
      if (!response.ok) throw new Error("The saved screen could not be updated.");
      setScreens((current) =>
        current.map((item) => (item.id === saved.id ? { ...item, screen, updatedAt: new Date().toISOString() } : item)),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The saved screen could not be updated.");
    }
  }

  async function deleteSaved(id: string) {
    if (!window.confirm("Delete this saved screen?")) return;
    setError(null);
    const response = await fetch(`/api/equity-research/saved-screens/${id}`, { method: "DELETE" });
    if (response.ok) setScreens((current) => current.filter((item) => item.id !== id));
    else setError("The saved screen could not be deleted.");
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[20rem_minmax(0,1fr)]">
      <aside className="border-border/55 bg-card/40 space-y-5 self-start rounded-xl border p-4 xl:sticky xl:top-20">
        <div>
          <h2 className="text-sm font-semibold">Screen filters</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            Filters run against the latest indexed typed snapshot. Metric filters exclude unknown values unless
            requested.
          </p>
        </div>

        <fieldset>
          <legend className="text-xs font-semibold">Coverage</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {coverageOptions.map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={draft.coverage.includes(value)}
                  onChange={() =>
                    setDraft((current) => ({ ...current, coverage: toggleValue(current.coverage, value) }))
                  }
                />{" "}
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-xs font-semibold">Security type</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {securityTypeOptions.map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={draft.securityTypes.includes(value)}
                  onChange={() =>
                    setDraft((current) => ({ ...current, securityTypes: toggleValue(current.securityTypes, value) }))
                  }
                />{" "}
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        <label className="block">
          <span className="text-xs font-semibold">SIC-derived sectors</span>
          <select
            multiple
            size={5}
            value={draft.sectors}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                sectors: Array.from(event.currentTarget.selectedOptions, (option) => option.value),
              }))
            }
            className="border-input bg-background mt-2 w-full rounded-lg border px-2 py-1 text-xs"
          >
            {sectorOptions.map((sector) => (
              <option key={sector} value={sector}>
                {sector}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground mt-1 block text-[0.65rem]">
            Use Ctrl/Cmd to select multiple project-owned SIC groups.
          </span>
        </label>

        <div className="space-y-3">
          {numericFilters.map(([label, key]) => (
            <label key={key} className="block">
              <span className="text-muted-foreground text-xs">{label}</span>
              <input
                value={draft[key]}
                onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))}
                inputMode="decimal"
                className="border-input bg-background mt-1 h-9 w-full rounded-lg border px-2 text-xs"
                placeholder="No limit"
              />
            </label>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-muted-foreground text-xs">Sort</span>
            <select
              value={draft.sortField}
              onChange={(event) =>
                setDraft((current) => ({ ...current, sortField: event.target.value as FilterDraft["sortField"] }))
              }
              className="border-input bg-background mt-1 h-9 w-full rounded-lg border px-2 text-xs"
            >
              <option value="market_cap">Market cap</option>
              <option value="revenue_growth_ttm">Revenue growth</option>
              <option value="operating_margin">Operating margin</option>
              <option value="fcf_yield">FCF yield</option>
              <option value="debt_to_equity">Debt/equity</option>
              <option value="token_liquidity_usd">DEX liquidity</option>
              <option value="latest_filing_at">Latest filing</option>
              <option value="display_name">Name</option>
            </select>
          </label>
          <label className="block">
            <span className="text-muted-foreground text-xs">Direction</span>
            <select
              value={draft.sortDirection}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  sortDirection: event.target.value as FilterDraft["sortDirection"],
                }))
              }
              className="border-input bg-background mt-1 h-9 w-full rounded-lg border px-2 text-xs"
            >
              <option value="desc">Descending</option>
              <option value="asc">Ascending</option>
            </select>
          </label>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={draft.includeUnknown}
            onChange={(event) => setDraft((current) => ({ ...current, includeUnknown: event.target.checked }))}
          />{" "}
          Include unknown metric values
        </label>
        <Button type="button" className="w-full" disabled={running} onClick={() => void run()}>
          {running ? "Screening…" : "Run screen"}
        </Button>
        {error ? (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        ) : null}

        <div className="border-border/45 border-t pt-4">
          <h3 className="text-xs font-semibold">Save this screen</h3>
          <div className="mt-2 flex gap-2">
            <input
              value={saveName}
              onChange={(event) => setSaveName(event.target.value)}
              maxLength={120}
              placeholder="Screen name"
              className="border-input bg-background h-8 min-w-0 flex-1 rounded-lg border px-2 text-xs"
            />
            <Button type="button" size="sm" variant="secondary" disabled={!saveName.trim()} onClick={() => void save()}>
              Save
            </Button>
          </div>
          {screens.length ? (
            <div className="mt-3 space-y-2">
              {screens.slice(0, 12).map((saved) => (
                <div key={saved.id} className="border-border/40 rounded-lg border p-2">
                  <input
                    value={saved.name}
                    maxLength={120}
                    aria-label={`Name for saved screen ${saved.name}`}
                    onChange={(event) =>
                      setScreens((current) =>
                        current.map((item) => (item.id === saved.id ? { ...item, name: event.target.value } : item)),
                      )
                    }
                    className="border-input bg-background h-7 w-full rounded border px-2 text-xs"
                  />
                  <div className="mt-1 flex gap-2">
                    <button
                      type="button"
                      disabled={running}
                      className="text-primary text-[0.68rem] hover:underline"
                      onClick={() => {
                        setDraft(draftFor(saved.screen));
                        void run(saved.screen);
                      }}
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      disabled={!saved.name.trim()}
                      className="text-primary text-[0.68rem] hover:underline disabled:opacity-50"
                      onClick={() => void updateSaved(saved)}
                    >
                      Update with current filters
                    </button>
                    <button
                      type="button"
                      className="text-destructive ml-auto text-[0.68rem] hover:underline"
                      onClick={() => void deleteSaved(saved.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground mt-2 text-xs">No saved screens yet.</p>
          )}
        </div>
      </aside>

      <section aria-busy={running}>
        <div className="mb-2 flex items-center justify-between px-1">
          <h2 className="text-sm font-semibold">Screen results</h2>
          <span className="text-muted-foreground text-xs">{rows.length} matches on this page</span>
        </div>
        {rows.length === 0 ? (
          <div className="border-border/55 text-muted-foreground rounded-xl border border-dashed p-12 text-center text-sm">
            No indexed securities meet every selected condition.
          </div>
        ) : (
          <>
            <div className="grid gap-3 md:hidden">
              {rows.map((row) => (
                <article key={row.security.id} className="border-border/55 bg-card/35 rounded-xl border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <Link
                        prefetch={false}
                        className="hover:text-primary font-semibold"
                        href={`/research/${row.security.id}`}
                      >
                        {row.security.token.symbol} · {row.security.displayName}
                      </Link>
                      <span className="text-muted-foreground block text-xs">
                        {row.security.primaryTicker ?? "No underlying ticker"}
                      </span>
                    </div>
                    <ResearchCoverageBadge coverage={row.security.coverageTier} />
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground text-[0.62rem]">Market cap</dt>
                      <dd className="font-mono">
                        {formatResearchValue(row.marketCap.value, { currency: row.marketCap.currency, compact: true })}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-[0.62rem]">Revenue growth</dt>
                      <dd className="font-mono">
                        {formatResearchValue(row.revenueGrowthTtm.value, { unit: row.revenueGrowthTtm.unit })}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-[0.62rem]">Operating margin</dt>
                      <dd className="font-mono">
                        {formatResearchValue(row.operatingMargin.value, { unit: row.operatingMargin.unit })}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-[0.62rem]">DEX liquidity</dt>
                      <dd className="font-mono">
                        {formatResearchValue(row.prices.tokenMarket.liquidityUsd, { currency: "USD", compact: true })}
                      </dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>
            <div className="border-border/55 bg-card/35 hidden overflow-x-auto rounded-xl border md:block">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead className="text-muted-foreground bg-background/35">
                  <tr>
                    <th className="px-3 py-3">Security</th>
                    <th className="px-3 py-3">Coverage</th>
                    <th className="px-3 py-3 text-right">Market cap</th>
                    <th className="px-3 py-3 text-right">Revenue growth</th>
                    <th className="px-3 py-3 text-right">Operating margin</th>
                    <th className="px-3 py-3 text-right">DEX liquidity</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.security.id} className="border-border/45 border-t">
                      <td className="px-3 py-3">
                        <Link
                          prefetch={false}
                          className="hover:text-primary font-semibold"
                          href={`/research/${row.security.id}`}
                        >
                          {row.security.token.symbol} · {row.security.displayName}
                        </Link>
                        <span className="text-muted-foreground block">
                          {row.security.primaryTicker ?? "No underlying ticker"}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <ResearchCoverageBadge coverage={row.security.coverageTier} />
                      </td>
                      <td className="px-3 py-3 text-right font-mono">
                        {formatResearchValue(row.marketCap.value, { currency: row.marketCap.currency, compact: true })}
                      </td>
                      <td className="px-3 py-3 text-right font-mono">
                        {formatResearchValue(row.revenueGrowthTtm.value, { unit: row.revenueGrowthTtm.unit })}
                      </td>
                      <td className="px-3 py-3 text-right font-mono">
                        {formatResearchValue(row.operatingMargin.value, { unit: row.operatingMargin.unit })}
                      </td>
                      <td className="px-3 py-3 text-right font-mono">
                        {formatResearchValue(row.prices.tokenMarket.liquidityUsd, { currency: "USD", compact: true })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {page.nextCursor ? (
          <div className="mt-3 text-right">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={running}
              onClick={() => void run(screen, page.nextCursor ?? undefined)}
            >
              Next page
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
