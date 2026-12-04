import { Suspense } from "react";
import Link from "next/link";
import { ExternalLink, FileClock, FileText } from "lucide-react";
import { formatResearchDate } from "@/lib/equity-research-format";
import { equityResearchReads } from "@/lib/equity-research";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ResearchFilingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ securityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
      <FilingsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function FilingsContent({
  params,
  searchParams,
}: {
  params: Promise<{ securityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { securityId } = await params;
  const query = await searchParams;
  const categoryInput = first(query["category"]);
  const category = (["fundamentals", "material_event", "proxy", "insider", "fund", "other"] as const).find(
    (value) => value === categoryInput,
  );
  const yearValue = Number(first(query["year"]));
  const year = Number.isInteger(yearValue) && yearValue >= 1900 && yearValue <= 2200 ? yearValue : undefined;
  const search = (first(query["query"]) ?? "").trim().slice(0, 120);
  const cursor = first(query["cursor"]);
  const [filings, events] = await Promise.all([
    equityResearchReads.filings(securityId, {
      ...(category ? { category } : {}),
      ...(year ? { year } : {}),
      ...(search ? { query: search } : {}),
      ...(cursor ? { cursor } : {}),
      limit: 30,
    }),
    equityResearchReads.events(securityId, 50),
  ]);
  const nextPage = new URLSearchParams();
  if (category) nextPage.set("category", category);
  if (year) nextPage.set("year", year.toString());
  if (search) nextPage.set("query", search);
  if (filings.data.nextCursor) nextPage.set("cursor", filings.data.nextCursor);
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(18rem,.65fr)]">
      <div className="space-y-4">
        <form className="border-border/55 bg-card/35 grid gap-2 rounded-xl border p-3 sm:grid-cols-[minmax(0,1fr)_10rem_8rem_auto]">
          <label>
            <span className="sr-only">Search filing metadata</span>
            <input
              name="query"
              defaultValue={search}
              maxLength={120}
              placeholder="Form, item, or accession…"
              className="border-input bg-background h-9 w-full rounded-lg border px-3 text-xs"
            />
          </label>
          <label>
            <span className="sr-only">Filing category</span>
            <select
              name="category"
              defaultValue={category ?? ""}
              className="border-input bg-background h-9 w-full rounded-lg border px-2 text-xs"
            >
              <option value="">All categories</option>
              <option value="fundamentals">Fundamentals</option>
              <option value="material_event">Material events</option>
              <option value="proxy">Proxy</option>
              <option value="insider">Insider</option>
              <option value="fund">Fund</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>
            <span className="sr-only">Filing year</span>
            <input
              name="year"
              type="number"
              min={1900}
              max={2200}
              defaultValue={year}
              placeholder="Year"
              className="border-input bg-background h-9 w-full rounded-lg border px-2 text-xs"
            />
          </label>
          <button className="bg-secondary hover:bg-secondary/80 rounded-lg px-3 text-xs font-medium">Filter</button>
        </form>
        <section
          className="border-border/55 bg-card/35 overflow-hidden rounded-xl border"
          aria-labelledby="filings-heading"
        >
          <div className="border-border/45 flex items-center justify-between border-b px-4 py-3">
            <h2 id="filings-heading" className="text-sm font-semibold">
              SEC filing timeline
            </h2>
            <span className="text-muted-foreground text-xs">{filings.data.items.length} filings</span>
          </div>
          {filings.data.items.length === 0 ? (
            <div className="p-12 text-center">
              <FileText className="text-muted-foreground mx-auto size-6" />
              <p className="mt-3 text-sm font-medium">No matching filings</p>
              <p className="text-muted-foreground mt-1 text-xs">
                Metadata may not be indexed for this issuer or filter.
              </p>
            </div>
          ) : (
            <ol>
              {filings.data.items.map((filing) => (
                <li key={filing.id} className="border-border/45 border-t first:border-0">
                  <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                    <div className="bg-secondary flex size-10 shrink-0 items-center justify-center rounded-lg text-xs font-bold">
                      {filing.form}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          prefetch={false}
                          href={`/research/${securityId}/filings/${filing.accessionNumber}`}
                          className="hover:text-primary font-medium"
                        >
                          {filing.title}
                        </Link>
                        {filing.amendment ? (
                          <span className="rounded bg-amber-400/10 px-1.5 py-0.5 text-[0.65rem] text-amber-200">
                            Amendment
                          </span>
                        ) : null}
                        <span className="text-muted-foreground rounded bg-white/5 px-1.5 py-0.5 text-[0.65rem]">
                          {filing.category.replaceAll("_", " ")}
                        </span>
                      </div>
                      <p className="text-muted-foreground mt-1 text-xs">
                        Filed {formatResearchDate(filing.filedDate)}
                        {filing.reportDate ? ` · period ${filing.reportDate}` : ""} · accession{" "}
                        {filing.displayAccession}
                      </p>
                      <p className="text-muted-foreground mt-1 text-[0.68rem]">
                        Document: {filing.contentState.replaceAll("_", " ")}
                        {filing.inlineXbrl ? " · Inline XBRL" : ""}
                        {filing.items.length ? ` · Items ${filing.items.join(", ")}` : ""}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Link
                        prefetch={false}
                        href={`/research/${securityId}/filings/${filing.accessionNumber}`}
                        className="border-border hover:border-primary/40 rounded-lg border px-2.5 py-1.5 text-xs"
                      >
                        View indexed
                      </Link>
                      <a
                        href={filing.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-muted-foreground border-border hover:text-foreground rounded-lg border px-2.5 py-1.5 text-xs"
                      >
                        SEC <ExternalLink className="inline size-3" />
                      </a>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
        {filings.data.nextCursor ? (
          <div className="text-right">
            <Link
              prefetch={false}
              className="text-primary text-xs hover:underline"
              href={`/research/${securityId}/filings?${nextPage}`}
            >
              Older filings →
            </Link>
          </div>
        ) : null}
      </div>
      <aside className="border-border/55 bg-card/35 self-start rounded-xl border p-4">
        <div className="flex items-center gap-2">
          <FileClock className="size-4" />
          <h2 className="text-sm font-semibold">Filing-derived events</h2>
        </div>
        <p className="text-muted-foreground mt-1 text-xs">
          This is not a complete news feed. It includes deterministic SEC filing events and explicitly labelled
          estimates.
        </p>
        <ol className="mt-4 space-y-4">
          {events.data.map((event) => (
            <li key={event.id} className="border-border border-l pl-3">
              <div className="text-xs font-medium">{event.title}</div>
              <div className="text-muted-foreground mt-0.5 text-[0.65rem]">
                {formatResearchDate(event.occurredAt ?? event.announcedAt ?? event.effectiveAt)} ·{" "}
                {event.type.replaceAll("_", " ")}
                {event.estimated ? " · estimated" : ""}
              </div>
              {event.summary ? (
                <p className="text-muted-foreground mt-1 text-xs leading-relaxed">{event.summary}</p>
              ) : null}
            </li>
          ))}
          {events.data.length === 0 ? <li className="text-muted-foreground text-xs">No events are indexed.</li> : null}
        </ol>
      </aside>
    </div>
  );
}
