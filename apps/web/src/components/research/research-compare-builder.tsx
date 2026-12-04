"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { EquitySecuritySummary, EquityUniversePage, ResearchEnvelope } from "@robinhood-agent/shared";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";

export function ResearchCompareBuilder({
  securities,
  initialCursor,
  initialIds,
  maxSecurities,
}: {
  securities: EquitySecuritySummary[];
  initialCursor: string | null;
  initialIds: string[];
  maxSecurities: number;
}) {
  const router = useRouter();
  const [ids, setIds] = useState<string[]>(initialIds);
  const [{ options, cursor }, setOptions] = useState({ options: securities, cursor: initialCursor });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadMore() {
    if (!cursor) return;
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ cursor, limit: "100" });
      const { data } = await apiFetch<ResearchEnvelope<EquityUniversePage>>(`/api/equity-research/securities?${query}`);
      const seen = new Set(options.map((security) => security.id));
      const nextOptions = [...options];
      for (const { security } of data.items) {
        if (!seen.has(security.id)) nextOptions.push(security);
      }
      setOptions({ options: nextOptions, cursor: data.nextCursor });
    } catch {
      setError("Could not load more securities. Try again.");
    } finally {
      setLoading(false);
    }
  }

  function set(index: number, value: string) {
    setIds((current) => {
      const next = [...current];
      if (value) next[index] = value;
      else next.splice(index, 1);
      return [...new Set(next.filter(Boolean))].slice(0, maxSecurities);
    });
  }
  return (
    <div className="border-border/55 bg-card/35 flex flex-wrap items-end gap-2 rounded-xl border p-3">
      {Array.from({ length: maxSecurities }, (_, index) => (
        <label key={index} className="min-w-44 flex-1">
          <span className="text-muted-foreground text-[0.65rem] uppercase">
            Security {index + 1}
            {index < 2 ? " (required)" : ""}
          </span>
          <select
            value={ids[index] ?? ""}
            onChange={(event) => set(index, event.target.value)}
            className="border-input bg-background mt-1 h-9 w-full rounded-lg border px-2 text-xs"
          >
            <option value="">Select…</option>
            {options.map((security) => (
              <option
                key={security.id}
                value={security.id}
                disabled={ids.includes(security.id) && ids[index] !== security.id}
              >
                {security.token.symbol} · {security.displayName}
              </option>
            ))}
          </select>
        </label>
      ))}
      <Button
        type="button"
        disabled={ids.length < 2}
        onClick={() => router.push(`/research/compare?securities=${ids.join(",")}`)}
      >
        Compare
      </Button>
      {cursor ? (
        <Button type="button" variant="secondary" disabled={loading} onClick={() => void loadMore()}>
          {loading ? "Loading securities…" : "Load more securities"}
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive w-full text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
