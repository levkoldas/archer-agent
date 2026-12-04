"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { EquityWatchlist } from "@robinhood-agent/shared";
import { ResearchCoverageBadge } from "@/components/research/research-badge";
import { Button } from "@/components/ui/button";

export function ResearchWatchlistView({ initial }: { initial: EquityWatchlist }) {
  const router = useRouter();
  const [watchlist, setWatchlist] = useState(initial);
  const [name, setName] = useState(initial.name);
  const [error, setError] = useState<string | null>(null);
  async function rename() {
    const response = await fetch(`/api/equity-research/watchlists/${watchlist.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (response.ok) setWatchlist((current) => ({ ...current, name, updatedAt: new Date().toISOString() }));
    else setError("Could not rename the watchlist.");
  }
  async function remove(securityId: string) {
    const response = await fetch(`/api/equity-research/watchlists/${watchlist.id}/items`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ securityId }),
    });
    if (response.ok)
      setWatchlist((current) => ({
        ...current,
        items: current.items.filter((item) => item.id !== securityId),
        updatedAt: new Date().toISOString(),
      }));
    else setError("Could not remove the security.");
  }
  async function deleteList() {
    const response = await fetch(`/api/equity-research/watchlists/${watchlist.id}`, { method: "DELETE" });
    if (response.ok) router.push("/research");
    else setError("Could not delete the watchlist.");
  }
  return (
    <div className="space-y-4">
      <div className="border-border/55 bg-card/35 flex flex-wrap items-center gap-2 rounded-xl border p-3">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={120}
          className="border-input bg-background h-9 min-w-56 flex-1 rounded-lg border px-3 text-sm font-medium"
          aria-label="Watchlist name"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!name.trim() || name === watchlist.name}
          onClick={() => void rename()}
        >
          Rename
        </Button>
        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => void deleteList()}>
          Delete
        </Button>
        {error ? (
          <p role="alert" className="text-destructive basis-full text-xs">
            {error}
          </p>
        ) : null}
      </div>
      {watchlist.items.length === 0 ? (
        <div className="border-border/55 rounded-xl border border-dashed p-12 text-center">
          <h2 className="text-sm font-semibold">This watchlist is empty</h2>
          <p className="text-muted-foreground mt-1 text-xs">Open a security and use “Add to watchlist.”</p>
          <Link prefetch={false} href="/research" className="text-primary mt-3 inline-block text-xs hover:underline">
            Browse securities
          </Link>
        </div>
      ) : (
        <div className="border-border/55 bg-card/35 overflow-hidden rounded-xl border">
          <ul>
            {watchlist.items.map((security) => (
              <li
                key={security.id}
                className="border-border/45 flex flex-col gap-3 border-t p-4 first:border-0 sm:flex-row sm:items-center"
              >
                <div className="flex-1">
                  <Link
                    prefetch={false}
                    href={`/research/${security.id}`}
                    className="hover:text-primary font-semibold"
                  >
                    {security.token.symbol} · {security.displayName}
                  </Link>
                  <p className="text-muted-foreground mt-1 text-xs">
                    {security.primaryTicker ?? "No underlying ticker"} ·{" "}
                    {security.issuer?.sector ?? security.securityType.replaceAll("_", " ")}
                  </p>
                </div>
                <ResearchCoverageBadge coverage={security.coverageTier} />
                <Link
                  prefetch={false}
                  href={`/research/compare?securities=${security.id}`}
                  className="text-muted-foreground hover:text-foreground text-xs"
                >
                  Compare
                </Link>
                <button
                  type="button"
                  className="text-destructive text-xs hover:underline"
                  onClick={() => void remove(security.id)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-muted-foreground px-1 text-[0.68rem]">
        Watchlist membership contributes to an aggregate hot-sync priority; it never creates a provider poll per user.
      </p>
    </div>
  );
}
