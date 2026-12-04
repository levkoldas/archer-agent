"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

const automaticRetryAttempts = new Map<string, number>();

export default function ResearchError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [retrying, setRetrying] = useState(true);

  useEffect(() => {
    const retryKey = `research-auto-retry:${window.location.pathname}:${error.digest ?? "unknown"}`;
    const now = Date.now();
    let previousAttempt = automaticRetryAttempts.get(retryKey) ?? 0;
    try {
      const storedAttempt = Number(window.sessionStorage.getItem(retryKey));
      if (Number.isFinite(storedAttempt)) previousAttempt = Math.max(previousAttempt, storedAttempt);
    } catch {
      // The in-memory guard still prevents a remount loop in hardened browser
      // contexts where session storage is unavailable.
    }
    if (now - previousAttempt < 30_000) {
      const timeout = window.setTimeout(() => setRetrying(false), 0);
      return () => window.clearTimeout(timeout);
    }
    automaticRetryAttempts.set(retryKey, now);
    try {
      window.sessionStorage.setItem(retryKey, String(now));
    } catch {
      // Best-effort persistence; the module-level guard remains authoritative.
    }
    const timeout = window.setTimeout(() => {
      setRetrying(false);
      reset();
    }, 1_000);
    return () => window.clearTimeout(timeout);
  }, [error.digest, reset]);

  return (
    <div role="alert" className="rounded-xl border border-border/55 bg-card/35 p-8 text-center">
      <h2 className="font-semibold">
        {retrying ? "Reconnecting to the local research index" : "Research is unavailable"}
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {retrying
          ? "Retrying the local read automatically."
          : "The local index did not respond. No upstream provider request was attempted."}
      </p>
      <Button type="button" variant="secondary" className="mt-4" onClick={reset} disabled={retrying}>
        {retrying ? "Retrying…" : "Try again"}
      </Button>
    </div>
  );
}
