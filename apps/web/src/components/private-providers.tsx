"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { authClient } from "@/lib/auth-client";
import type { QueryScope } from "@/lib/query-keys";
import { QueryScopeContext } from "@/lib/query-scope";
import { recordReceipt } from "@/lib/observation-age";
import { registerPrivateClient } from "@/lib/private-query-lifecycle";
function ScopedClient({ scope, children }: { scope: QueryScope; children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 0, retry: 1, refetchOnWindowFocus: true } } }));
  useEffect(() => registerPrivateClient(client), [client]);
  return <QueryScopeContext value={scope}><QueryClientProvider client={client}>{children}</QueryClientProvider></QueryScopeContext>;
}
export function PrivateProviders({ initialScope, children }: { initialScope: QueryScope; children: ReactNode }) {
  const session = authClient.useSession();
  const [scope, setScope] = useState(initialScope);
  const [ended, setEnded] = useState(false);
  const [changing, setChanging] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let request: AbortController | undefined;
    let ended = false;
    const end = () => {
      ended = true;
      request?.abort();
      setEnded(true);
    };
    const refresh = () => {
      // Polling/focus must not repeatedly abort a slow but valid response.
      if (request || ended) return;
      const currentRequest = new AbortController(); request = currentRequest;
      const timeout = window.setTimeout(() => currentRequest.abort(), 10_000);
      void fetch("/api/query-scope", { signal: currentRequest.signal, cache: "no-store" }).then(async response => {
        if (!active || currentRequest.signal.aborted) return;
        if (response.status === 401 || response.status === 403) { end(); return; }
        if (!response.ok) throw new Error("Session context unavailable");
        const next = await response.json() as QueryScope;
        if (active && !currentRequest.signal.aborted) { recordReceipt(next, response.headers.get("date")); setScope(current => JSON.stringify(current) === JSON.stringify(next) ? current : next); setChanging(false); setRefreshFailed(false); }
      }).catch(() => {
        if (active && !ended && request === currentRequest) setRefreshFailed(true);
      }).finally(() => {
        window.clearTimeout(timeout);
        if (request === currentRequest) request = undefined;
      });
    };
    const changed = () => { setChanging(true); setRefreshFailed(false); request?.abort(); request = undefined; refresh(); };
    refresh();
    const timer = setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    window.addEventListener("private-scope-refresh", changed);
    window.addEventListener("private-session-ending", end);
    return () => { active = false; request?.abort(); clearInterval(timer); window.removeEventListener("focus", refresh); window.removeEventListener("private-scope-refresh", changed); window.removeEventListener("private-session-ending", end); };
  }, [session.data?.user.id]);
  if (ended || (!session.isPending && session.data?.user.id !== scope.userId)) {
    return <div role="status" className="space-y-3 p-6 text-sm text-muted-foreground">
      <p>Your session has ended. Sign in to continue.</p>
      <a href="/login?next=%2Fagent" className="underline underline-offset-4">Sign in</a>
    </div>;
  }
  return <>{changing ? <div role="status" className="space-y-3 p-6 text-sm text-muted-foreground">
    <p>{refreshFailed ? "Your account connection could not be refreshed. Try reloading the page." : "Updating your account connection…"}</p>
    {refreshFailed ? <button type="button" className="underline underline-offset-4" onClick={() => window.location.reload()}>Reload</button> : null}
  </div> : null}<div style={{ display: changing ? "none" : "contents" }}><ScopedClient key={JSON.stringify(scope)} scope={scope}>{children}</ScopedClient></div></>;
}
