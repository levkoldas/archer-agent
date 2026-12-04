"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Badge } from "@/components/ui/badge";
import { AgentCardHistory } from "./agent-card-history";
import type { A2aAgentConnection } from "./agent-connections-panel";

type A2aAgentInterface = {
  id: string;
  ordinal: number;
  binding: "http_json" | "jsonrpc" | "grpc";
  url: string;
  protocolVersion: string;
  tenant: string | null;
  interfaceFingerprint: string;
  supportedByArcher: boolean;
  selected: boolean;
};

type A2aAgentSkillDetail = {
  skillId: string;
  name: string;
  description: string;
  permission: string;
  risk: string;
  enabled: boolean;
  driftStatus: string;
  allowedDataScopes: string[];
  aggregateFingerprint: string;
  approvedFingerprint: string | null;
};

/** Agent connection detail (§18.2): card identity, selected interface,
 *  approved-vs-discovered skills, trust status, and diagnostics. */
export function AgentConnectionDetail(props: {
  connection: A2aAgentConnection; onClose: () => void; onChanged: () => void;
}) {
  const [detail, setDetail] = useState<{
    connection: A2aAgentConnection; interfaces: A2aAgentInterface[]; skills: A2aAgentSkillDetail[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const endpoint = `/api/connections/agents/${props.connection.id}`;
  const connection = detail?.connection ?? props.connection;
  const interfaces = detail?.interfaces ?? [];
  const skills = detail?.skills ?? [];

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Failed to load connection detail");
        const body = await response.json() as NonNullable<typeof detail>;
        if (!controller.signal.aborted) setDetail(body);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Failed to load connection detail");
      }
    })();
    return () => controller.abort();
  }, [endpoint]);

  async function mutate(action: "discover" | "toggle") {
    setSaving(true);
    setError(null);
    try {
      const response = action === "discover"
        ? await fetch(`${endpoint}/discover`, { method: "POST" })
        : await fetch(endpoint, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            enabled: !connection.enabled,
            expectedConfigurationRevision: connection.configurationRevision,
            expectedCardRevision: connection.cardRevision,
          }),
        });
      if (response.ok) {
        setDetail(await response.json() as NonNullable<typeof detail>);
      } else {
        const current = await fetch(endpoint, { cache: "no-store" });
        if (current.ok) setDetail(await current.json() as NonNullable<typeof detail>);
        const body = await response.json() as { error?: string };
        setError(body.error ?? "Connection update failed");
      }
      props.onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Connection update failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer open onOpenChange={(open) => !open && props.onClose()}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>{props.connection.label}</DrawerTitle>
          <DrawerDescription className="break-all">{props.connection.cardUrl}</DrawerDescription>
        </DrawerHeader>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto px-4">
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Badge variant="secondary">trust: {connection.trustStatus}</Badge>
            <Badge variant="secondary">status: {connection.status}</Badge>
            <Badge variant="secondary">config rev {connection.configurationRevision}</Badge>
            <Badge variant="secondary">card rev {connection.cardRevision}</Badge>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">Interfaces</p>
            <div className="space-y-2">
              {interfaces.map((iface) => (
                <div key={iface.id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
                  <span className="break-all">{iface.url}</span>
                  <div className="flex shrink-0 gap-2">
                    <Badge variant="secondary">{iface.binding}</Badge>
                    {iface.selected && <Badge>selected</Badge>}
                    {!iface.supportedByArcher && <Badge variant="secondary">unsupported</Badge>}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">Agent Card history</p>
            <AgentCardHistory connectionId={props.connection.id} />
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">Skills</p>
            <div className="space-y-2">
              {skills.map((skill) => (
                <div key={skill.skillId} className="rounded-lg border p-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{skill.name}</span>
                    <Badge variant={skill.driftStatus === "approved" && skill.enabled ? "default" : "secondary"}>
                      {skill.driftStatus}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{skill.description}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 p-4">
          <Button variant="outline" disabled={!detail || saving} onClick={() => void mutate("discover")}>
            Rediscover Agent Card
          </Button>
          <Button
            disabled={saving || !detail || (!connection.enabled && (!interfaces.some((iface) => iface.selected && iface.supportedByArcher) ||
              !["needs_review", "connected"].includes(connection.status) ||
              !skills.some((skill) => skill.enabled && skill.permission === "allow_delegate" &&
                skill.allowedDataScopes.includes("user_instruction"))))}
            onClick={() => void mutate("toggle")}
          >
            {connection.enabled ? "Disable delegation" : "Enable delegation"}
          </Button>
          <Button variant="outline" onClick={props.onClose}>
            Close
          </Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
