"use client";

import { ShieldCheck } from "lucide-react";
import { apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type SessionsResponse = {
  sessions: Array<{
    id: string;
    chainId: number;
    provider: string;
    status: string;
    expiresAt: string;
    providerRevocationUnverified: boolean;
  }>;
};

export function SessionsView() {
  const queryKeys = useQueryKeys();
  const query = useApiQuery<SessionsResponse>(queryKeys.chainSessions, "/api/chain/sessions", {
    staleTime: 15_000,
  });

  const disableMutation = useApiMutation<{ disabled: boolean }, { id: string }>(
    ({ id }) => `/api/chain/sessions/${id}`,
    "DELETE",
    { invalidates: [queryKeys.chainSessions] },
  );

  const sessions = query.data?.sessions ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="size-4" /> Delegated sessions
        </CardTitle>
        <CardDescription>
          New delegated sessions are unavailable. Stopping a session here does not revoke it at the wallet provider.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {query.isPending ? (
          <p className="text-muted-foreground text-sm">Loading session history…</p>
        ) : query.isError ? (
          <p role="alert" className="text-destructive text-sm">Unable to load session history.</p>
        ) : sessions.length === 0 ? (
          <p className="text-muted-foreground text-sm">No delegated session history.</p>
        ) : (
          sessions.map((session) => (
            <div key={session.id} className="bg-muted/40 rounded-lg px-3 py-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  {session.provider} · chain {session.chainId}
                </span>
                <Badge variant="secondary">
                  {session.status === "expired"
                    ? "Expired in Archer"
                    : session.status === "active" || session.status === "revocation_pending"
                      ? "Unavailable in Archer"
                      : "Disabled in Archer"}
                </Badge>
              </div>
              <div className="text-muted-foreground mt-1 text-xs">
                {session.providerRevocationUnverified ? "Provider revocation not verified. " : ""}
                Recorded expiry: {new Date(session.expiresAt).toLocaleString()}
              </div>
              {session.status === "active" || session.status === "revocation_pending" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1"
                  disabled={disableMutation.isPending}
                  onClick={() => disableMutation.mutate({ id: session.id })}
                >
                  Stop in Archer
                </Button>
              ) : null}
            </div>
          ))
        )}
        {disableMutation.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {apiErrorMessage(disableMutation.error, "Unable to stop the session.")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
