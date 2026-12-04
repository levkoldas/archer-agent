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
import { Switch } from "@/components/ui/switch";
import type { A2aAgentConnection } from "./agent-connections-panel";

type A2aAgentSkill = {
  skillId: string;
  name: string;
  description: string;
  tags: string[];
  inputModes: string[];
  outputModes: string[];
  aggregateFingerprint: string;
  approvedFingerprint: string | null;
  permission: "blocked" | "allow_delegate";
  risk: string;
  enabled: boolean;
  driftStatus: string;
  allowedDataScopes: string[];
};


/** Skill review (§18.5): the user sees the exact card/skill data and Archer's
 *  independent assessment; approval is CAS-protected against the displayed
 *  discovery. A stale browser cannot approve a newer discovery. */
export function AgentSkillReview(props: { connection: A2aAgentConnection; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<{ connection: A2aAgentConnection; skills: A2aAgentSkill[] } | null>(null);
  const skills = detail?.skills ?? null;
  const [selected, setSelected] = useState<A2aAgentSkill | null>(null);
  const [allow, setAllow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/connections/agents/${props.connection.id}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Failed to load agent skills");
        const body = await response.json() as NonNullable<typeof detail>;
        if (!controller.signal.aborted) setDetail(body);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Failed to load agent skills");
      }
    })();
    return () => controller.abort();
  }, [props.connection.id]);

  async function approve(skill: A2aAgentSkill) {
    if (!detail) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/connections/agents/${props.connection.id}/skills/${encodeURIComponent(skill.skillId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedConfigurationRevision: detail.connection.configurationRevision,
          expectedCardRevision: detail.connection.cardRevision,
          expectedDiscoveredFingerprint: skill.aggregateFingerprint,
          permission: allow ? "allow_delegate" : "blocked",
          enabled: allow,
          allowedDataScopes: allow ? ["user_instruction"] : [],
        }),
      });
      if (!response.ok) {
        const body = (await response.json()) as { error?: string };
        throw new Error(body.error ?? "Approval failed");
      }
      const { skill: saved } = await response.json() as { skill: A2aAgentSkill };
      setDetail((current) => current && ({
        ...current, skills: current.skills.map((item) => item.skillId === saved.skillId ? saved : item),
      }));
      setSelected(null);
      props.onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Approval failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer open onOpenChange={(open) => !open && props.onClose()}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>Review skills · {props.connection.label}</DrawerTitle>
          <DrawerDescription>
            Remote Agent Card claims are evidence, not proof. Any skill that can cause an external side effect stays
            blocked. Approval binds the exact discovered fingerprint; a stale browser cannot approve a newer discovery.
          </DrawerDescription>
        </DrawerHeader>
        <div className="max-h-[60vh] space-y-3 overflow-y-auto px-4">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {skills === null ? (
            <div className="bg-secondary/50 h-32 animate-pulse rounded-xl" />
          ) : skills.length === 0 ? (
            <p className="text-sm text-muted-foreground">No skills declared by this agent.</p>
          ) : (
            skills.map((skill) => (
              <div key={skill.skillId} className="rounded-xl border p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{skill.name}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{skill.description}</p>
                  </div>
                  <Badge variant={skill.driftStatus === "approved" && skill.enabled ? "default" : "secondary"}>
                    {skill.driftStatus}
                  </Badge>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Badge variant="secondary">{skill.risk.replaceAll("_", " ")}</Badge>
                  <Badge variant="secondary">in: {skill.inputModes.join(", ") || "none"}</Badge>
                  <Badge variant="secondary">out: {skill.outputModes.join(", ") || "none"}</Badge>
                </div>
                <div className="mt-3 flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelected(skill);
                      setAllow(skill.permission === "allow_delegate");
                    }}
                  >
                    Review & approve
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
        {selected && (
          <div className="space-y-4 border-t p-4">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">Allow delegation for {selected.name}</p>
              <Switch checked={allow} onCheckedChange={setAllow} aria-label={`Allow delegation for ${selected.name}`} />
            </div>
            {allow && <p className="text-sm text-muted-foreground">Only the bounded instruction is sent to the remote agent.</p>}
            <div className="flex gap-2">
              <Button onClick={() => void approve(selected)} disabled={saving}>
                {saving ? "Saving…" : allow ? "Approve delegation" : "Keep blocked"}
              </Button>
              <Button variant="outline" onClick={() => setSelected(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}
