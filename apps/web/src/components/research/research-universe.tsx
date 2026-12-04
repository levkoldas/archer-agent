import Link from "next/link";
import { ArrowRight, Database, FileText, Search, SlidersHorizontal } from "lucide-react";
import type {
  EquityCoverageSummary,
  EquitySavedScreen,
  EquityUniversePage,
  EquityUniverseQuery,
  EquityWatchlistSummary,
} from "@robinhood-agent/shared";
import { ResearchCoverageBadge, ResearchIdentityBadge } from "@/components/research/research-badge";
import { Button } from "@/components/ui/button";
import { formatResearchDate, formatResearchValue } from "@/lib/equity-research-format";

export function CoverageSummary({ coverage }: { coverage: EquityCoverageSummary }) {
  const entries = [
    ["Universe", coverage.total],
    ["Full", coverage.full],
    ["Partial", coverage.fundamentalsPartial + coverage.filingsOnly],
    ["Market only", coverage.marketOnly],
    ["Unresolved", coverage.unresolved],
    ["Funds", coverage.funds],
    ["Foreign", coverage.foreign],
    ["Private", coverage.private],
    ["Unsupported", coverage.unsupported],
  ] as const;
  return (
    <section
      aria-labelledby="coverage-heading"
      className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5 2xl:grid-cols-9"
    >
      <h2 id="coverage-heading" className="sr-only">
        Coverage summary
      </h2>
      {entries.map(([label, value]) => (
        <div key={label} className="border-border/55 bg-card/45 rounded-xl border px-3 py-3">
          <div className="text-muted-foreground text-[0.7rem] uppercase tracking-[0.12em]">{label}</div>
          <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
        </div>
      ))}
    </section>
  );
}

export function SavedResearchRail({
  watchlists,
  screens,
}: {
  watchlists: EquityWatchlistSummary[];
  screens: EquitySavedScreen[];
}) {
  if (watchlists.length === 0 && screens.length === 0) return null;
  return (
    <section aria-labelledby="saved-research-heading" className="border-border/55 bg-card/35 rounded-xl border p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="saved-research-heading" className="text-sm font-semibold">
          Saved research
        </h2>
        <Link prefetch={false} href="/research/screener" className="text-primary text-xs hover:underline">
          Open screener
        </Link>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {watchlists.map((watchlist) => (
          <Link
            key={watchlist.id}
            prefetch={false}
            href={`/research/watchlists/${watchlist.id}`}
            className="border-border/50 bg-background/40 hover:border-primary/40 min-w-48 rounded-lg border p-3"
          >
            <span className="text-xs font-medium">{watchlist.name}</span>
            <span className="text-muted-foreground mt-1 block text-[0.7rem]">{watchlist.itemCount} securities</span>
          </Link>
        ))}
        {screens.map((screen) => (
          <Link
            key={screen.id}
            prefetch={false}
            href={`/research/screener?saved=${screen.id}`}
            className="border-border/50 bg-background/40 hover:border-primary/40 min-w-48 rounded-lg border p-3"
          >
            <span className="text-xs font-medium">{screen.name}</span>
            <span className="text-muted-foreground mt-1 block text-[0.7rem]">Saved screen</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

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

export function ResearchSearchForm({ query }: { query: EquityUniverseQuery }) {
  return (
    <form
      action="/research"
      className="border-border/55 bg-card/45 grid gap-2 rounded-xl border p-3 md:grid-cols-2 xl:grid-cols-5"
      role="search"
    >
      <label className="relative">
        <span className="sr-only">Search securities</span>
        <Search className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2" />
        <input
          name="query"
          defaultValue={query.query}
          maxLength={120}
          placeholder="Name, ticker, ISIN, or token address…"
          className="border-input bg-background/45 focus:border-primary h-10 w-full rounded-lg border pl-10 pr-3 text-sm outline-none"
        />
      </label>
      <label>
        <span className="sr-only">Coverage filter</span>
        <select
          name="coverage"
          defaultValue={query.coverage?.[0] ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">All coverage</option>
          <option value="full">Full</option>
          <option value="fundamentals_partial">Fundamentals partial</option>
          <option value="filings_only">Filings only</option>
          <option value="fund">Funds</option>
          <option value="market_only">Market only</option>
          <option value="unsupported">Unsupported</option>
        </select>
      </label>
      <label>
        <span className="sr-only">Security type filter</span>
        <select
          name="securityType"
          defaultValue={query.securityTypes?.[0] ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">All instrument types</option>
          <option value="common_stock">Common stock</option>
          <option value="preferred_stock">Preferred stock</option>
          <option value="adr">ADR</option>
          <option value="etf">ETF</option>
          <option value="fund">Fund</option>
          <option value="private">Private</option>
          <option value="other">Other</option>
        </select>
      </label>
      <label>
        <span className="sr-only">SIC-derived sector filter</span>
        <select
          name="sector"
          defaultValue={query.sectors?.[0] ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">All SIC sectors</option>
          {sectorOptions.map((sector) => (
            <option key={sector} value={sector}>
              {sector}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="sr-only">Profitability filter</span>
        <select
          name="profitability"
          defaultValue={query.profitability ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">Any profitability</option>
          <option value="profitable">Profitable</option>
          <option value="unprofitable">Unprofitable</option>
          <option value="unknown">Unknown</option>
        </select>
      </label>
      <label>
        <span className="sr-only">Revenue growth filter</span>
        <select
          name="growth"
          defaultValue={query.growth ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">Any revenue growth</option>
          <option value="growing">Growing TTM</option>
          <option value="contracting">Contracting TTM</option>
          <option value="flat">Flat TTM</option>
          <option value="unknown">Growth unavailable</option>
        </select>
      </label>
      <label>
        <span className="sr-only">Valuation coverage filter</span>
        <select
          name="valuation"
          defaultValue={query.valuation ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">Any valuation coverage</option>
          <option value="available">Market cap available</option>
          <option value="unavailable">Valuation unavailable</option>
        </select>
      </label>
      <label>
        <span className="sr-only">Token liquidity filter</span>
        <select
          name="liquidity"
          defaultValue={query.liquidity ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">Any token liquidity</option>
          <option value="healthy">Healthy</option>
          <option value="thin">Thin</option>
          <option value="stale">Stale</option>
          <option value="unavailable">Unavailable</option>
        </select>
      </label>
      <label>
        <span className="sr-only">Freshness filter</span>
        <select
          name="freshness"
          defaultValue={query.freshness ?? ""}
          className="border-input bg-background/45 h-10 w-full rounded-lg border px-3 text-sm"
        >
          <option value="">Any freshness</option>
          <option value="fresh">Fresh (24h)</option>
          <option value="stale">Stale</option>
          <option value="unknown">Unknown</option>
        </select>
      </label>
      <Button type="submit" className="xl:col-start-5">
        <SlidersHorizontal className="size-4" /> Apply filters
      </Button>
      <p className="text-muted-foreground text-[0.68rem] md:col-span-2 xl:col-span-full">
        Need exact valuation, growth, leverage, or liquidity thresholds?{" "}
        <Link prefetch={false} href="/research/screener" className="text-primary hover:underline">
          Open the advanced local screener.
        </Link>
      </p>
    </form>
  );
}

function nextPageHref(query: EquityUniverseQuery, cursor: string): string {
  const params = new URLSearchParams({ query: query.query, cursor });
  if (query.coverage?.[0]) params.set("coverage", query.coverage[0]);
  if (query.securityTypes?.[0]) params.set("securityType", query.securityTypes[0]);
  if (query.sectors?.[0]) params.set("sector", query.sectors[0]);
  if (query.profitability) params.set("profitability", query.profitability);
  if (query.growth) params.set("growth", query.growth);
  if (query.valuation) params.set("valuation", query.valuation);
  if (query.liquidity) params.set("liquidity", query.liquidity);
  if (query.freshness) params.set("freshness", query.freshness);
  return `/research?${params.toString()}`;
}

export function ResearchUniverse({ page, query }: { page: EquityUniversePage; query: EquityUniverseQuery }) {
  if (page.items.length === 0) {
    return (
      <div className="border-border/55 bg-card/35 rounded-xl border px-6 py-14 text-center">
        <Search className="text-muted-foreground mx-auto mb-3 size-6" />
        <h2 className="text-sm font-semibold">No securities match this search</h2>
        <p className="text-muted-foreground mt-1 text-xs">
          Try a company name, token symbol, underlying ticker, ISIN, or full token address.
        </p>
      </div>
    );
  }
  return (
    <section aria-labelledby="universe-heading">
      <div className="mb-2 flex items-center justify-between px-1">
        <h2 id="universe-heading" className="text-sm font-semibold">
          Covered Stock Token universe
        </h2>
        <span className="text-muted-foreground text-xs">{page.items.length} rows</span>
      </div>
      <div className="grid gap-3 md:hidden">
        {page.items.map((row) => (
          <article key={row.security.id} className="border-border/55 bg-card/35 rounded-xl border p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <Link prefetch={false} href={`/research/${row.security.id}`} className="hover:text-primary font-semibold">
                  {row.security.token.symbol} · {row.security.displayName}
                </Link>
                <p className="text-muted-foreground truncate text-xs">
                  {row.security.primaryTicker ?? "No underlying ticker"}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <ResearchCoverageBadge coverage={row.security.coverageTier} />
                {row.security.identityStatus !== "resolved" ? (
                  <ResearchIdentityBadge status={row.security.identityStatus} />
                ) : null}
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-muted-foreground text-[0.62rem]">RHJ raw underlier</dt>
                <dd className="font-mono">
                  {formatResearchValue(row.prices.underlyingReference.value, {
                    currency: row.prices.underlyingReference.currency,
                  })}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[0.62rem]">DEX token</dt>
                <dd className="font-mono">
                  {formatResearchValue(row.prices.tokenMarket.value, {
                    currency: row.prices.tokenMarket.quoteCurrency,
                  })}
                  <span className="text-muted-foreground block font-sans text-[0.6rem]">
                    {row.tokenLiquidityStatus}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[0.62rem]">Market cap</dt>
                <dd className="font-mono">
                  {formatResearchValue(row.marketCap.value, { currency: row.marketCap.currency, compact: true })}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-[0.62rem]">Operating margin</dt>
                <dd className="font-mono">
                  {formatResearchValue(row.operatingMargin.value, { unit: row.operatingMargin.unit })}
                </dd>
              </div>
            </dl>
            <div className="border-border/40 mt-3 flex items-center justify-between border-t pt-2 text-[0.68rem]">
              <span className="text-muted-foreground">
                {row.latestFiling
                  ? `${row.latestFiling.form} · ${formatResearchDate(row.latestFiling.filedDate)}`
                  : "No filing indexed"}
              </span>
              <Link prefetch={false} href={`/research/${row.security.id}`} className="text-primary">
                Open research →
              </Link>
            </div>
          </article>
        ))}
      </div>
      <div className="border-border/55 bg-card/35 hidden overflow-x-auto rounded-xl border md:block">
        <table className="w-full min-w-[1080px] border-collapse text-left text-sm">
          <thead className="text-muted-foreground bg-background/35 text-[0.68rem] uppercase tracking-[0.08em]">
            <tr>
              <th className="px-4 py-3">Security</th>
              <th className="px-3 py-3">Coverage</th>
              <th className="px-3 py-3 text-right">RHJ raw underlier</th>
              <th className="px-3 py-3 text-right">DEX token</th>
              <th className="px-3 py-3 text-right">Issuer market cap</th>
              <th className="px-3 py-3 text-right">Revenue growth</th>
              <th className="px-3 py-3 text-right">Operating margin</th>
              <th className="px-3 py-3">Latest filing</th>
              <th className="px-3 py-3">Freshness</th>
              <th className="px-3 py-3">
                <span className="sr-only">Open</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((row) => (
              <tr key={row.security.id} className="border-border/45 border-t transition-colors hover:bg-white/[0.025]">
                <td className="px-4 py-3">
                  <Link
                    prefetch={false}
                    href={`/research/${row.security.id}`}
                    className="hover:text-primary focus-visible:outline-primary font-semibold"
                  >
                    {row.security.token.symbol}
                  </Link>
                  <div className="text-muted-foreground max-w-64 truncate text-xs">
                    {row.security.displayName}
                    {row.security.primaryTicker ? ` · ${row.security.primaryTicker}` : ""}
                  </div>
                </td>
                <td className="px-3 py-3">
                  <div className="flex flex-col items-start gap-1">
                    <ResearchCoverageBadge coverage={row.security.coverageTier} />
                    {row.security.identityStatus !== "resolved" ? (
                      <ResearchIdentityBadge status={row.security.identityStatus} />
                    ) : null}
                  </div>
                </td>
                <td
                  className="px-3 py-3 text-right font-mono text-xs tabular-nums"
                  title={row.prices.underlyingReference.asOf ?? "No RHJ timestamp"}
                >
                  {formatResearchValue(row.prices.underlyingReference.value, {
                    currency: row.prices.underlyingReference.currency,
                  })}
                </td>
                <td
                  className="px-3 py-3 text-right font-mono text-xs tabular-nums"
                  title={`Token execution market · ${row.tokenLiquidityStatus}`}
                >
                  {formatResearchValue(row.prices.tokenMarket.value, {
                    currency: row.prices.tokenMarket.quoteCurrency,
                  })}
                  <span className="text-muted-foreground block font-sans text-[0.65rem]">
                    {row.tokenLiquidityStatus}
                  </span>
                </td>
                <td className="px-3 py-3 text-right font-mono text-xs tabular-nums">
                  {formatResearchValue(row.marketCap.value, { currency: row.marketCap.currency, compact: true })}
                </td>
                <td className="px-3 py-3 text-right font-mono text-xs tabular-nums">
                  {formatResearchValue(row.revenueGrowthTtm.value, { unit: row.revenueGrowthTtm.unit })}
                </td>
                <td className="px-3 py-3 text-right font-mono text-xs tabular-nums">
                  {formatResearchValue(row.operatingMargin.value, { unit: row.operatingMargin.unit })}
                </td>
                <td className="px-3 py-3 text-xs">
                  {row.latestFiling ? (
                    <a
                      href={row.latestFiling.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:text-primary"
                    >
                      <FileText className="mr-1 inline size-3.5" />
                      {row.latestFiling.form}
                      <span className="text-muted-foreground block">
                        {formatResearchDate(row.latestFiling.filedDate)}
                      </span>
                    </a>
                  ) : (
                    <span className="text-muted-foreground">Not indexed</span>
                  )}
                </td>
                <td className="px-3 py-3 text-xs">
                  <span className="text-muted-foreground">
                    {row.security.dataUpdatedAt ? formatResearchDate(row.security.dataUpdatedAt) : "Unknown"}
                  </span>
                </td>
                <td className="px-3 py-3">
                  <Link
                    prefetch={false}
                    href={`/research/${row.security.id}`}
                    aria-label={`Open research for ${row.security.displayName}`}
                    className="text-muted-foreground hover:text-primary"
                  >
                    <ArrowRight className="size-4" />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex items-center justify-between text-xs">
        <p className="text-muted-foreground flex items-center gap-1.5">
          <Database className="size-3.5" /> Local indexed data only; no provider request occurs here.
        </p>
        {page.nextCursor ? (
          <Link prefetch={false} href={nextPageHref(query, page.nextCursor)} className="text-primary hover:underline">
            Next page →
          </Link>
        ) : null}
      </div>
    </section>
  );
}
