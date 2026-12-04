import { Suspense } from "react";
import Link from "next/link";
import { Network, Scale } from "lucide-react";
import { ResearchCoverageBadge } from "@/components/research/research-badge";
import { metricDisplay } from "@/lib/equity-research-format";
import { equityResearchReads } from "@/lib/equity-research";

export default function ResearchPeersPage({ params }: { params: Promise<{ securityId: string }> }) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-white/[0.02]" />}>
      <PeersContent params={params} />
    </Suspense>
  );
}

async function PeersContent({ params }: { params: Promise<{ securityId: string }> }) {
  const { securityId } = await params;
  const peers = await equityResearchReads.peers(securityId, 12);
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border/55 bg-card/35 p-4"><div className="flex items-center gap-2"><Network className="size-4" /><h2 className="text-sm font-semibold">Covered-universe peers</h2></div><p className="text-muted-foreground mt-2 text-xs leading-relaxed">Peers use curated overrides first, then public SEC SIC, the project&apos;s broad-sector mapping, and size similarity. This is not proprietary GICS classification or analyst-selected comparable-company advice.</p></section>
      {peers.data.length === 0 ? <div className="rounded-xl border border-dashed border-border/55 p-12 text-center"><h2 className="text-sm font-semibold">No compatible covered peers</h2><p className="text-muted-foreground mt-1 text-xs">The bounded Stock Token universe may not contain another resolved operating company in this issuer&apos;s SIC or sector.</p></div> : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{peers.data.map((peer) => <article key={peer.security.id} className="rounded-xl border border-border/55 bg-card/40 p-4"><div className="flex items-start justify-between gap-2"><div><Link prefetch={false} href={`/research/${peer.security.id}`} className="font-semibold hover:text-primary">{peer.security.token.symbol} · {peer.security.displayName}</Link><p className="text-muted-foreground mt-1 text-xs">{peer.security.primaryTicker ?? "No underlying ticker"} · {peer.security.issuer?.sector ?? peer.security.issuer?.sicDescription ?? "Unclassified"}</p></div><ResearchCoverageBadge coverage={peer.security.coverageTier} /></div><div className="text-muted-foreground mt-3 flex items-center gap-1.5 text-[0.68rem]"><Scale className="size-3.5" /> {peer.reason.replaceAll("_", " ")} · score {peer.score.toFixed(2)}</div><dl className="mt-3 grid grid-cols-2 gap-2">{peer.metrics.slice(0, 6).map((metric) => <div key={metric.key} className="rounded-lg bg-background/35 p-2"><dt className="text-muted-foreground truncate text-[0.62rem] uppercase">{metric.label}</dt><dd className="mt-1 font-mono text-xs">{metricDisplay(metric)}</dd></div>)}</dl><div className="mt-3 flex gap-3 text-xs"><Link prefetch={false} href={`/research/${peer.security.id}`} className="text-primary hover:underline">Open research</Link><Link prefetch={false} href={`/research/compare?securities=${securityId},${peer.security.id}`} className="text-primary hover:underline">Compare</Link></div></article>)}</div>}
    </div>
  );
}
