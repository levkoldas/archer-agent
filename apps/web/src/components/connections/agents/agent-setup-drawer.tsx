"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerCloseButton,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Custom A2A agent connection setup (§17.3): canonicalize + dedupe the card
 *  URL, create a pending row, then bounded card discovery runs in the
 *  background. Never marks connected before card/interface/auth validation. */
export function AgentSetupDrawer(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [agentCardUrl, setAgentCardUrl] = useState("");
  const [preferredBinding, setPreferredBinding] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/connections/agents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName,
          agentCardUrl,
          ...(preferredBinding ? { preferredBinding } : {}),
          credential: { type: "none" },
        }),
      });
      if (!response.ok) {
        const body = (await response.json()) as { error?: string };
        throw new Error(body.error ?? "Failed to add agent connection");
      }
      props.onCreated();
      setDisplayName("");
      setAgentCardUrl("");
      setPreferredBinding("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to add agent connection");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer open={props.open} onOpenChange={props.onOpenChange}>
      <DrawerContent className="sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(100%,38rem)] sm:rounded-none sm:rounded-l-2xl">
        <DrawerCloseButton />
        <DrawerHeader>
          <DrawerTitle>Add remote agent</DrawerTitle>
          <DrawerDescription>
            Enter the Agent Card URL. Archer fetches the card through guarded egress, verifies signatures, and lists
            skills for review. No skill is executable until it is policy-eligible and human-approved.
          </DrawerDescription>
        </DrawerHeader>
        <div className="flex-1 space-y-4 overflow-y-auto px-5 pb-4 sm:px-6">
          <div className="space-y-2">
            <Label htmlFor="agent-display-name">Display name</Label>
            <Input
              id="agent-display-name"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Reviewed market agent"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-card-url">Agent Card URL (HTTPS)</Label>
            <Input
              id="agent-card-url"
              value={agentCardUrl}
              onChange={(event) => setAgentCardUrl(event.target.value)}
              placeholder="https://agent.example.com/.well-known/agent-card.json"
              inputMode="url"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-binding">Preferred binding (optional)</Label>
            <select
              id="agent-binding"
              className="border-border/65 bg-card h-10 w-full rounded-xl border px-3 text-sm"
              value={preferredBinding}
              onChange={(event) => setPreferredBinding(event.target.value)}
            >
              <option value="">First supported interface</option>
              <option value="http_json">HTTP+JSON</option>
              <option value="jsonrpc">JSON-RPC</option>
            </select>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DrawerFooter className="border-border/50 border-t">
          <Button onClick={() => void submit()} disabled={submitting || !displayName || !agentCardUrl}>
            {submitting ? "Adding…" : "Add agent"}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
