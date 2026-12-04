"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BookmarkPlus, Sparkles } from "lucide-react";
import type { EquityBrief, EquityWatchlistSummary } from "@robinhood-agent/shared";
import { Button } from "@/components/ui/button";

export function CreateResearchWatchlist() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  async function create() {
    const response = await fetch("/api/equity-research/watchlists", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) {
      setMessage("Could not create the watchlist.");
      return;
    }
    const result = (await response.json()) as { id: string; name: string };
    router.push(`/research/watchlists/${result.id}`);
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/55 bg-card/35 p-3">
      <span className="text-xs font-medium">New watchlist</span>
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        maxLength={120}
        placeholder="Long-term compounders"
        className="h-8 min-w-52 flex-1 rounded-lg border border-input bg-background px-2 text-xs"
      />
      <Button type="button" size="sm" variant="secondary" disabled={!name.trim()} onClick={() => void create()}>
        Create
      </Button>
      {message ? (
        <span role="alert" className="text-xs text-destructive">
          {message}
        </span>
      ) : null}
    </div>
  );
}

export function ResearchWatchlistControl({
  securityId,
  watchlists,
}: {
  securityId: string;
  watchlists: EquityWatchlistSummary[];
}) {
  const [watchlistId, setWatchlistId] = useState(watchlists[0]?.id ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  if (watchlists.length === 0)
    return (
      <Link prefetch={false} href="/research" className="text-xs text-primary hover:underline">
        Create a watchlist from the research home
      </Link>
    );
  async function add() {
    if (!watchlistId) return;
    setState("saving");
    const response = await fetch(`/api/equity-research/watchlists/${watchlistId}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ securityId }),
    });
    setState(response.ok ? "saved" : "error");
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={watchlistId}
        onChange={(event) => {
          setWatchlistId(event.target.value);
          setState("idle");
        }}
        className="h-9 rounded-lg border border-input bg-background px-2 text-xs"
        aria-label="Choose research watchlist"
      >
        {watchlists.map((watchlist) => (
          <option key={watchlist.id} value={watchlist.id}>
            {watchlist.name}
          </option>
        ))}
      </select>
      <Button type="button" size="sm" variant="secondary" disabled={state === "saving"} onClick={() => void add()}>
        <BookmarkPlus className="size-3.5" /> {state === "saved" ? "Saved" : state === "saving" ? "Saving…" : "Add"}
      </Button>
      {state === "error" ? (
        <span role="alert" className="text-xs text-destructive">
          Could not update the watchlist.
        </span>
      ) : null}
    </div>
  );
}

export function ResearchBriefPanel({ securityId }: { securityId: string }) {
  const [brief, setBrief] = useState<EquityBrief | null>(null);
  const [loading, setLoading] = useState<"deterministic" | "generated" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const briefId = brief?.id;
    if (!briefId || (brief.status !== "queued" && brief.status !== "generating")) return;
    let disposed = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch(`/api/equity-research/briefs/${briefId}`, { signal: controller.signal, cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error("Brief status refresh failed");
          return response.json() as Promise<EquityBrief>;
        })
        .then((nextBrief) => {
          if (!disposed) setBrief(nextBrief);
        })
        .catch((cause: unknown) => {
          if (!disposed && !(cause instanceof DOMException && cause.name === "AbortError")) {
            setError(cause instanceof Error ? cause.message : "Brief status refresh failed");
          }
        });
    }, 1_500);
    return () => {
      disposed = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [brief?.id, brief?.status]);
  async function request(kind: "deterministic" | "generated") {
    setLoading(kind);
    setError(null);
    try {
      const response = await fetch(`/api/equity-research/securities/${securityId}/briefs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const payload = (await response.json()) as EquityBrief | { error?: string };
      if (!response.ok) throw new Error("error" in payload && payload.error ? payload.error : "Brief request failed");
      setBrief(payload as EquityBrief);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Brief request failed");
    } finally {
      setLoading(null);
    }
  }
  return (
    <section className="rounded-xl border border-border/55 bg-card/40 p-4" aria-labelledby="brief-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="brief-heading" className="text-sm font-semibold">
            Research brief
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Bounded to the indexed inputs and citations shown here.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={loading !== null}
            onClick={() => void request("deterministic")}
          >
            Deterministic
          </Button>
          <Button type="button" size="sm" disabled={loading !== null} onClick={() => void request("generated")}>
            <Sparkles className="size-3.5" /> Generate
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {loading ? <div className="mt-4 h-24 animate-pulse rounded-lg bg-white/[0.025]" /> : null}
      {brief ? (
        <div className="mt-4 space-y-4">
          <div className="text-[0.68rem] text-muted-foreground">
            {brief.kind === "generated"
              ? `${brief.status} · model ${brief.modelProvider ?? "pending"}:${brief.modelAlias ?? "pending"}`
              : "Deterministic synthesis"}{" "}
            · input cutoff {new Date(brief.dataCutoff).toLocaleString()}
          </div>
          {brief.status === "queued" || brief.status === "generating" ? (
            <p className="text-sm" role="status">
              Generation is {brief.status}. This panel refreshes automatically.
            </p>
          ) : brief.status === "failed" ? (
            <p className="text-sm text-destructive" role="alert">
              Generation failed: {(brief.failureCode ?? "brief_generation_failed").replaceAll("_", " ")}. You can retry
              with Generate.
            </p>
          ) : (
            brief.sections.map((section) => (
              <article key={section.heading}>
                <h3 className="text-xs font-semibold tracking-[0.08em] uppercase">{section.heading}</h3>
                <p className="mt-1 text-sm leading-relaxed whitespace-pre-line text-muted-foreground">{section.text}</p>
                <p className="mt-1 text-[0.65rem] text-primary/80">
                  Sources: {section.sourceIds.length > 0 ? section.sourceIds.join(", ") : "No source-specific claim"}
                </p>
              </article>
            ))
          )}
        </div>
      ) : null}
    </section>
  );
}
