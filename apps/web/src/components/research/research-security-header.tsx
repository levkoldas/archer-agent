import Link from "next/link";
import { ExternalLink, LineChart, Quote, ShieldCheck } from "lucide-react";
import type { EquityOverview, ResearchEnvelopeMeta } from "@robinhood-agent/shared";
import { ROBINHOOD_CHAIN_MAINNET_NETWORK } from "@robinhood-agent/robinhood-chain/networks";
import { ResearchCoverageBadge, ResearchIdentityBadge } from "@/components/research/research-badge";
import { ResearchTabs } from "@/components/research/research-tabs";
import { formatResearchDateTime, formatResearchValue } from "@/lib/equity-research-format";

function formatSignedPercent(value: string | null): string | null {
  if (!value) return null;
  const [integer = "0", fraction = ""] = value.split(".");
  const rounded = fraction.slice(0, 2).padEnd(2, "0");
  return `${value.startsWith("-") ? "" : "+"}${integer}.${rounded}%`;
}

export function ResearchSecurityHeader({ overview, meta }: { overview: EquityOverview; meta: ResearchEnvelopeMeta }) {
  const { security, prices } = overview;
  const divergence = formatSignedPercent(prices.tokenMarket.spreadToReferencePct);
  return (
    <div className="sticky top-14 z-10 -mx-3 mb-6 rounded-xl border border-border/60 bg-background/90 px-3 pt-4 shadow-xl shadow-black/10 backdrop-blur-xl sm:mx-0 sm:px-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="bg-primary/15 text-primary flex size-10 items-center justify-center rounded-xl text-sm font-bold">{security.token.symbol.slice(0, 2)}</span>
            <div>
              <h1 className="truncate text-xl font-semibold tracking-[-0.025em]">{security.displayName}</h1>
              <p className="text-muted-foreground text-xs">{security.issuer?.legalName ?? "Issuer unresolved"}{security.primaryTicker ? ` · ${security.primaryTicker}${security.primaryExchange ? ` / ${security.primaryExchange}` : ""}` : ""}</p>
            </div>
            <ResearchCoverageBadge coverage={security.coverageTier} />
            <ResearchIdentityBadge status={security.identityStatus} />
          </div>
          <div className="text-muted-foreground mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[0.7rem]">
            <a href={`${ROBINHOOD_CHAIN_MAINNET_NETWORK.explorerUrl}/address/${security.token.address}`} target="_blank" rel="noreferrer" className="hover:text-foreground">Token {security.token.address.slice(0, 8)}…{security.token.address.slice(-6)} <ExternalLink className="inline size-3" /></a>
            {security.isin ? <span>ISIN {security.isin}</span> : <span>ISIN not supplied/resolved</span>}
            <span>{security.securityType.replaceAll("_", " ")}</span>
            <span>Shares basis {security.sharesBasis.replaceAll("_", " ")}</span>
            {security.securityType === "adr" || security.adrRatio ? <span>ADR ratio {security.adrRatio ?? "unresolved"} · quote basis {security.adrQuoteBasis}</span> : null}
            <Link href={`/stocks?symbol=${encodeURIComponent(security.token.symbol)}`} prefetch={false} className="hover:text-foreground">Open token-market workspace →</Link>
          </div>
        </div>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:w-[31rem]">
          <div className="rounded-lg border border-primary/20 bg-primary/[0.055] p-3">
            <div className="text-muted-foreground flex items-center gap-1.5 text-[0.68rem] uppercase tracking-[0.08em]"><Quote className="size-3.5" /> RHJ raw underlier</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums">{formatResearchValue(prices.underlyingReference.value, { currency: prices.underlyingReference.currency })}</div>
            <div className="text-muted-foreground mt-1 text-[0.65rem]">As of {formatResearchDateTime(prices.underlyingReference.asOf)}</div>
          </div>
          <div className="rounded-lg border border-accent/20 bg-accent/[0.045] p-3">
            <div className="text-muted-foreground flex items-center gap-1.5 text-[0.68rem] uppercase tracking-[0.08em]"><LineChart className="size-3.5" /> DEX token execution market</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums">{formatResearchValue(prices.tokenMarket.value, { currency: prices.tokenMarket.quoteCurrency })}</div>
            <div className="text-muted-foreground mt-1 text-[0.65rem]">{divergence ? `${divergence} vs RHJ token reference ${formatResearchValue(prices.tokenReference.value, { currency: prices.tokenReference.currency })} · ` : ""}{prices.tokenMarket.status.replaceAll("_", " ")} · Liquidity {formatResearchValue(prices.tokenMarket.liquidityUsd, { currency: "USD", compact: true })}</div>
          </div>
        </div>
      </div>
      <details className="group mt-3 border-t border-border/45 py-2 text-xs">
        <summary className="text-muted-foreground flex cursor-pointer list-none items-center gap-1.5 py-1 hover:text-foreground"><ShieldCheck className="size-3.5" /> Sources & freshness · cutoff {formatResearchDateTime(meta.freshestSourceAt)} · {meta.stale ? "stale/partial" : "current"}</summary>
        <div className="grid gap-2 py-2 sm:grid-cols-2 lg:grid-cols-3">
          <div className="rounded-lg border border-border/45 bg-card/40 p-2"><div className="font-medium">Security identity basis</div><div className="text-muted-foreground mt-0.5">FIGI {security.figi ?? "—"} · composite {security.compositeFigi ?? "—"} · class {security.shareClassFigi ?? "—"}</div><div className="text-muted-foreground mt-0.5">{security.issuerSecurityCount} active issuer security class(es) · shares {security.sharesBasis} · quote {security.adrQuoteBasis}</div></div>
          {meta.sources.length > 0 ? meta.sources.map((source) => <div key={source.id} className="rounded-lg border border-border/45 bg-card/40 p-2"><div className="font-medium">{source.label}</div><div className="text-muted-foreground mt-0.5">{source.provider} · as of {formatResearchDateTime(source.asOf ?? source.retrievedAt)}</div>{source.url ? <a href={source.url} target="_blank" rel="noreferrer" className="text-primary mt-1 inline-block hover:underline">Open source <ExternalLink className="inline size-3" /></a> : null}</div>) : <p className="text-muted-foreground">No source references have been indexed for this coverage tier.</p>}
          {meta.warnings.map((warning) => <div key={`${warning.code}:${warning.message}`} className="rounded-lg border border-amber-400/25 bg-amber-400/5 p-2 text-amber-100"><strong>{warning.code.replaceAll("_", " ")}</strong><p className="mt-0.5 text-amber-100/75">{warning.message}</p></div>)}
        </div>
      </details>
      <ResearchTabs securityId={security.id} />
    </div>
  );
}
