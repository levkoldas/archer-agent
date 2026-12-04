"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AgentSetupDrawer } from "./agent-setup-drawer";
import { AgentSkillReview } from "./agent-skill-review";
import { AgentConnectionDetail } from "./agent-connection-detail";

export type A2aAgentConnection = {
  id: string;
  source: "catalog" | "custom";
  catalogKey: string | null;
  label: string;
  cardUrl: string;
  cardOrigin: string;
  selectedBinding: "http_json" | "jsonrpc" | "grpc" | null;
  selectedProtocolVersion: string | null;
  authType: "none" | "bearer" | "api_key_header" | "oauth2";
  enabled: boolean;
  status: string;
  trustStatus: string;
  configurationRevision: number;
  cardRevision: number;
  authRevision: number;
  connectedAt: string | null;
  lastHealthyAt: string | null;
  lastErrorAt: string | null;
  createdAt: string;
  updatedAt: string;
};

function trustLabel(trustStatus: string): string {
  switch (trustStatus) {
    case "verified":
      return "Signed & verified";
    case "unsigned":
      return "Unverified";
    case "verification_failed":
      return "Signature failed";
    case "key_unavailable":
      return "Key unavailable";
    case "revoked":
      return "Revoked";
    default:
      return "Unknown";
  }
}

function statusVariant(status: string): "default" | "secondary" | "destructive" {
  if (status === "connected" || status === "pending" || status === "verifying") return "default";
  if (status === "needs_review" || status === "auth_required") return "secondary";
  return "destructive";
}

/** Agents (A2A) panel (§15.1, §18.2): remote-agent connections are their own
 *  protocol domain — never MCP entries with a different icon. */
export function AgentConnectionsPanel() {
  const [connections, setConnections] = useState<A2aAgentConnection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [reviewing, setReviewing] = useState<A2aAgentConnection | null>(null);
  const [selected, setSelected] = useState<A2aAgentConnection | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/connections/agents", { cache: "no-store" });
      if (!response.ok) throw new Error("Failed to load agent connections");
      const body = (await response.json()) as { connections: A2aAgentConnection[] };
      setConnections(body.connections);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load agent connections");
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  if (error) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-destructive">{error}</CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          Reviewed remote agents Archer can delegate to. Agent Cards, skills, and messages are untrusted external data.
        </p>
        <Button onClick={() => setSetupOpen(true)}>Add agent</Button>
      </div>
      {connections === null ? (
        <div className="bg-secondary/50 h-40 animate-pulse rounded-2xl" />
      ) : connections.length === 0 ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            No agent connections yet. Add a reviewed remote agent to enable delegation.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {connections.map((connection) => (
            <Card key={connection.id}>
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base">{connection.label}</CardTitle>
                  <p className="mt-1 text-xs text-muted-foreground break-all">{connection.cardOrigin}</p>
                </div>
                <Badge variant={statusVariant(connection.status)}>{connection.status.replaceAll("_", " ")}</Badge>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex flex-wrap gap-2">
                  <Badge variant={connection.trustStatus === "verified" ? "default" : "secondary"}>
                    {trustLabel(connection.trustStatus)}
                  </Badge>
                  <Badge variant="secondary">{connection.selectedBinding ?? "no interface"}</Badge>
                  <Badge variant="secondary">A2A {connection.selectedProtocolVersion ?? "?"}</Badge>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setSelected(connection)}>
                    View detail
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setReviewing(connection)}>
                    Review skills
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <AgentSetupDrawer
        open={setupOpen}
        onOpenChange={setSetupOpen}
        onCreated={() => {
          setSetupOpen(false);
          void load();
        }}
      />
      {reviewing && <AgentSkillReview connection={reviewing} onClose={() => setReviewing(null)} onChanged={() => void load()} />}
      {selected && <AgentConnectionDetail connection={selected} onClose={() => setSelected(null)} onChanged={() => void load()} />}
    </div>
  );
}
