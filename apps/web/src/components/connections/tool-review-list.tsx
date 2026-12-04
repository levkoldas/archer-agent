"use client";

import { useMutation } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, updateToolPermissions } from "@/lib/api";

export const connectionToolViewSchema = z
  .object({
    name: z.string(),
    description: z.string().nullable(),
    inputSchema: z.record(z.string(), z.unknown()),
    discoveredFingerprint: z.string(),
    approvedFingerprint: z.string().nullable(),
    permission: z.enum(["blocked", "allow_read"]),
    risk: z.enum(["read", "preview", "side_effect", "blocked"]),
    reviewable: z.boolean().optional(),
    enabled: z.boolean(),
    driftStatus: z.enum(["unreviewed", "approved", "changed", "removed"]),
    policyReason: z.string().nullable(),
    approvedAt: z.string().nullable(),
  })
  .passthrough();

export type ConnectionToolView = z.infer<typeof connectionToolViewSchema>;

export function ToolReviewList({
  connectionId,
  tools,
  maxApprovedTools,
  onSaved,
}: {
  connectionId: string;
  tools: ConnectionToolView[];
  maxApprovedTools?: number;
  onSaved: () => Promise<void>;
}) {
  const [selected, setSelected] = useState(
    () =>
      new Set(
        tools.filter((tool) => tool.risk === "read" && tool.permission === "allow_read").map((tool) => tool.name),
      ),
  );
  const mutation = useMutation({
    mutationFn: () =>
      updateToolPermissions(connectionId, {
        tools: tools.map((tool) => ({
          name: tool.name,
          permission: selected.has(tool.name) ? "allow_read" : "blocked",
          reviewedFingerprint: tool.discoveredFingerprint,
        })),
      }),
    onSuccess: async () => {
      toast.success("Tool review saved");
      await onSaved();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "Tool review could not be saved.")),
  });
  return (
    <div className="border-primary/20 bg-primary/5 grid gap-3 rounded-xl border p-4">
      <div>
        <strong className="text-sm">Review changed or new tools</strong>
        <p className="text-muted-foreground mt-1 text-xs">
          Only policy-eligible reads can be approved. Saving with no selections explicitly keeps every tool blocked.
        </p>
        {maxApprovedTools !== undefined ? (
          <p className="text-muted-foreground mt-1 text-xs">
            {selected.size} of {maxApprovedTools} read tools selected.
          </p>
        ) : null}
      </div>
      {tools.map((tool) => {
        const allowed = tool.risk === "read" && tool.driftStatus !== "removed";
        return (
          <label className="flex items-start gap-2 text-sm" key={tool.name}>
            <input
              className="mt-1"
              type="checkbox"
              disabled={
                !allowed ||
                (maxApprovedTools !== undefined && !selected.has(tool.name) && selected.size >= maxApprovedTools)
              }
              checked={allowed && selected.has(tool.name)}
              onChange={(event) =>
                setSelected((current) => {
                  const next = new Set(current);
                  if (event.target.checked) next.add(tool.name);
                  else next.delete(tool.name);
                  return next;
                })
              }
            />
            <span className="min-w-0">
              <span className="block">{tool.name.replace(/[_-]+/g, " ")}</span>
              <ToolPolicyDetails tool={tool} />
            </span>
          </label>
        );
      })}
      <Button size="sm" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
        <ShieldCheck />
        Save review
      </Button>
    </div>
  );
}

export function ToolPolicyDetails({ tool }: { tool: ConnectionToolView }) {
  return (
    <>
      <span className="text-muted-foreground mt-1 block text-xs">
        {tool.description?.trim() || "No description provided by the server."}
      </span>
      {tool.policyReason ? (
        <span className="text-muted-foreground mt-1 block text-xs">Archer policy: {tool.policyReason}</span>
      ) : null}
    </>
  );
}
