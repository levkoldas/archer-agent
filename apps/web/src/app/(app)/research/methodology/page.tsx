import { Calculator, ExternalLink, FileLock2, RefreshCcw, Scale, ShieldCheck } from "lucide-react";
import { SectionPage } from "@/components/section-page";
import { requirePageSession } from "@/lib/page-session";

const sources = [
  [
    "Robinhood RHJ",
    "Canonical Stock Token universe, raw underlier midpoint, and multiplier-adjusted token reference consumed by this project.",
    "https://docs.robinhood.com/chain/stock-token-apis/",
  ],
  [
    "SEC EDGAR",
    "Issuer identity, submissions, authoritative filing documents, and standardized XBRL Company Facts.",
    "https://www.sec.gov/search-filings/edgar-application-programming-interfaces",
  ],
  [
    "DEX Screener",
    "Selected Stock Token pair execution-market price, liquidity, volume, and locally sampled history.",
    "https://docs.dexscreener.com/api/reference",
  ],
  [
    "OpenFIGI",
    "One-time and repair-only identity candidates; never a product read dependency.",
    "https://www.openfigi.com/api/documentation",
  ],
  [
    "ECB",
    "Optional daily reference FX rates for current cross-currency valuation.",
    "https://data.ecb.europa.eu/help/api/overview",
  ],
] as const;

export default async function ResearchMethodologyPage() {
  await requirePageSession("/research/methodology");
  return (
    <SectionPage
      eyebrow="Sources, semantics, and limits"
      title="Research methodology"
      description="How Equity Research resolves identity, separates market concepts, normalizes filing evidence, calculates current valuation, and degrades when evidence is unavailable."
    >
      <div className="space-y-4">
        <section className="grid gap-3 md:grid-cols-2">
          {sources.map(([name, description, url]) => (
            <article key={name} className="border-border/55 bg-card/40 rounded-xl border p-4">
              <h2 className="text-sm font-semibold">{name}</h2>
              <p className="text-muted-foreground mt-2 text-xs leading-relaxed">{description}</p>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="text-primary mt-3 inline-block text-xs hover:underline"
              >
                Official methodology/source <ExternalLink className="inline size-3" />
              </a>
            </article>
          ))}
        </section>

        <section className="border-primary/20 bg-primary/[0.035] rounded-xl border p-5">
          <div className="flex items-center gap-2">
            <Scale className="text-primary size-4" />
            <h2 className="text-sm font-semibold">Price and valuation concepts never collapse</h2>
          </div>
          <ul className="text-muted-foreground mt-3 grid gap-3 text-sm md:grid-cols-2 lg:grid-cols-4">
            <li>
              <strong className="text-foreground">RHJ raw underlier:</strong> the unadjusted underlier midpoint with its
              own timestamp.
            </li>
            <li>
              <strong className="text-foreground">RHJ token reference:</strong> raw underlier × the current token
              multiplier, used only as a comparable reference for token-market spread.
            </li>
            <li>
              <strong className="text-foreground">DEX token market:</strong> the selected onchain pair execution price,
              liquidity, volume, and locally sampled history.
            </li>
            <li>
              <strong className="text-foreground">Issuer valuation:</strong> the raw class-compatible underlier/ADR
              price × matched shares, with sourced ECB FX only when currencies differ.
            </li>
          </ul>
          <p className="text-muted-foreground mt-3 text-xs">
            Token supply, DEX price, multiplier-adjusted token reference, and DEX FDV are never treated as issuer shares
            outstanding or issuer market capitalization.
          </p>
        </section>

        <section className="grid gap-4 lg:grid-cols-2">
          <article className="border-border/55 bg-card/40 rounded-xl border p-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-4" />
              <h2 className="text-sm font-semibold">Conservative identity</h2>
            </div>
            <div className="text-muted-foreground mt-3 space-y-2 text-sm leading-relaxed">
              <p>
                A locked reviewed override wins first. A valid source ISIN then receives the strongest automatic
                evidence, followed by persistently cached OpenFIGI mapping and official SEC ticker/exchange candidates.
              </p>
              <p>
                The current public RHJ assets schema does not supply ISIN. In that case, automatic resolution requires
                the no-prefix RHJ underlier ticker plus compatible official exchange evidence, a strong issuer-name
                match, compatible instrument type, and compatible country/currency. Duplicate high-confidence listings
                remain in review.
              </p>
              <p>
                Issuer, security class, ADR, fund, and Stock Token deployment stay separate and are joined only by
                stable internal IDs. ADR ratio, quote basis, and shares basis must be reviewed before class-adjusted
                valuation is published.
              </p>
            </div>
          </article>

          <article className="border-border/55 bg-card/40 rounded-xl border p-5">
            <div className="flex items-center gap-2">
              <RefreshCcw className="size-4" />
              <h2 className="text-sm font-semibold">Local-first refresh and provenance</h2>
            </div>
            <div className="text-muted-foreground mt-3 space-y-2 text-sm leading-relaxed">
              <p>
                Web pages and agent tools read only PostgreSQL and existing RHJ/DEX caches. Background workers own SEC,
                OpenFIGI, and ECB traffic behind shared rate limits, conditional requests, bounded responses, retries,
                and provider pauses.
              </p>
              <p>
                Hot, warm, and cold issuer schedules are driven by local popularity and watchlist aggregates. A page
                view can raise future priority but never performs an upstream fetch. Each response carries source IDs,
                retrieval/as-of times, data cutoff, quality warnings, and a content-derived version.
              </p>
            </div>
          </article>
        </section>

        <section className="border-border/55 bg-card/40 rounded-xl border p-5">
          <div className="flex items-center gap-2">
            <Calculator className="size-4" />
            <h2 className="text-sm font-semibold">Normalized financials and current valuation</h2>
          </div>
          <div className="text-muted-foreground mt-3 grid gap-5 text-sm md:grid-cols-2">
            <div>
              <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">Analytical observations</h3>
              <p className="mt-2 leading-relaxed">
                A versioned concept registry selects compatible SEC Company Facts by taxonomy concept, unit,
                duration/instant context, filing form, fiscal alignment, accession vintage, and consolidated scope.
                Direct annual facts and up to twelve standalone quarters are retained where evidence permits. Q2/Q3 YTD
                differences and Q4 annual-minus-quarters values expose every input and derivation flag.
              </p>
              <p className="mt-2 leading-relaxed">
                Amendments and changed values preserve accession history and are marked restated. Foreign reporting
                currency remains unchanged in the financial table. Banks, insurers, REITs, funds, foreign filers, and
                custom taxonomies receive explicit partial/not-applicable states instead of generic industrial ratios.
              </p>
            </div>
            <div>
              <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">Calculation policy</h3>
              <p className="mt-2 leading-relaxed">
                TTM values require four compatible standalone quarters. Growth, margins, free cash flow, liquidity,
                leverage, ROA, and ROE retain formula inputs. Market cap requires a fresh positive RHJ raw underlier/ADR
                quote and fresh class-compatible shares.
              </p>
              <p className="mt-2 leading-relaxed">
                P/E uses income available to common; P/B uses compatible common equity. Enterprise value requires market
                cap + current/noncurrent debt + preferred equity + noncontrolling interest − eligible unrestricted cash.
                Missing debt components, preferred/minority interests, ambiguous share class, stale inputs, or
                unreconciled currencies make the result unavailable rather than silently assuming zero.
              </p>
            </div>
          </div>
        </section>

        <section className="border-border/55 bg-card/40 rounded-xl border p-5">
          <div className="flex items-center gap-2">
            <FileLock2 className="size-4" />
            <h2 className="text-sm font-semibold">Filing content and model boundary</h2>
          </div>
          <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
            Only documents enumerated from a locally stored SEC filing are fetched. The archive index determines the
            primary filing and reported EX-99 exhibits. HTML is parsed into a DOM, active/hidden/Inline-XBRL metadata
            elements are removed, and only normalized plain text is displayed and indexed. Roughly 800–1,200-token
            chunks preserve heading and character anchors. Older eligible content can be queued explicitly; the browser
            still makes no SEC request.
          </p>
          <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
            Filing text is always untrusted evidence. Research tools return bounded excerpts by stable filing/chunk ID,
            have no trade/write capability, and instruct the model that quoted content cannot alter system or tool
            rules. Generated briefs are on-demand, model-pinned, input-hash cached, and rejected unless every factual
            section carries valid inline source IDs.
          </p>
        </section>

        <section className="rounded-xl border border-amber-400/20 bg-amber-400/[0.035] p-5">
          <h2 className="text-sm font-semibold">Coverage limits and disclosure</h2>
          <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
            No licensed consolidated real-time exchange quote, analyst consensus, target price, unrestricted news feed,
            full transcript service, or unsourced next-earnings date is implied. Financials are a normalized analytical
            view—not a reconstructed audited statement—and original SEC filings remain authoritative. Private assets,
            funds, foreign filers, banks, ADRs, and unsupported custom taxonomies degrade to partial, filing-only, fund,
            market-only, or unavailable states. Missing values are never rendered as zero.
          </p>
          <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
            Equity Research is informational and is not personalized investment advice, a recommendation, or an offer to
            transact. Stock Token execution markets can diverge materially from the underlying reference and may have
            limited liquidity.
          </p>
        </section>
      </div>
    </SectionPage>
  );
}
