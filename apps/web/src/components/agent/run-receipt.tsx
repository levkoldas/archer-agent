"use client";

import { useQuery } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { CheckCircle2, ChevronDown, CircleAlert, Clock3, LoaderCircle, Wrench } from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { apiFetch } from "@/lib/api";
import { cn } from "@/lib/utils";

type ToolPart = Extract<UIMessage["parts"][number], { type: `tool-${string}` }>;
type DynamicToolPart = Extract<UIMessage["parts"][number], { type: "dynamic-tool" }>;

const externalMetadataSchema = z.object({
  kind: z.literal("connected_source"),
  connectionLabel: z.string().min(1).max(64),
  connectionType: z.string().min(1).max(64),
  toolLabel: z.string().min(1).max(80),
});

const receiptToolSchema = z.object({
  toolName: z.string(),
  displayName: z.string(),
  sourceLabel: z.string(),
  status: z.enum(["ok", "error"]),
  durationMs: z.number().int().nullable(),
  catalogKey: z.string().nullable(),
});

const receiptSchema = z.object({
  runId: z.string(),
  providerId: z.string(),
  modelId: z.string(),
  status: z.string(),
  latencyMs: z.number().int().nullable(),
  tools: z.array(receiptToolSchema),
  connections: z.array(
    z.object({
      label: z.string(),
      driver: z.string(),
      endpointOrigin: z.string(),
      catalogKey: z.string().nullable(),
    }),
  ),
});

type ReceiptTool = z.infer<typeof receiptToolSchema>;

function isToolPart(part: UIMessage["parts"][number]): part is ToolPart {
  return part.type.startsWith("tool-");
}

function isDynamicToolPart(part: UIMessage["parts"][number]): part is DynamicToolPart {
  return part.type === "dynamic-tool";
}

function formatToolName(name: string): string {
  return name.replace(/^tool-/, "").replace(/[_-]+/g, " ");
}

function toolStatusFromPart(part: ToolPart | DynamicToolPart): "ok" | "error" | "pending" {
  if (part.state === "output-error") return "error";
  if (part.state === "output-available") return "ok";
  return "pending";
}

function toolsFromMessageParts(parts: UIMessage["parts"]): ReceiptTool[] {
  const entries: ReceiptTool[] = [];
  for (const part of parts) {
    if (!isToolPart(part) && !isDynamicToolPart(part)) continue;
    const metadata = externalMetadataSchema.safeParse("toolMetadata" in part ? part.toolMetadata : undefined);
    const rawName = isDynamicToolPart(part) ? part.toolName : part.type.replace(/^tool-/, "");
    const status = toolStatusFromPart(part);
    if (status === "pending") continue;
    entries.push({
      toolName: rawName,
      displayName: metadata.success ? metadata.data.toolLabel : formatToolName(rawName),
      sourceLabel: metadata.success ? metadata.data.connectionLabel : "Archer",
      status,
      durationMs: null,
      catalogKey: null,
    });
  }
  return entries;
}

function formatDuration(ms: number | null): string | null {
  if (ms === null || ms <= 0) return null;
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatRelativeTime(iso: string | null): string | null {
  if (!iso) return null;
  const delta = Date.now() - new Date(iso).getTime();
  if (delta < 60_000) return "just now";
  if (delta < 3_600_000) return `${Math.round(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)}h ago`;
  return `${Math.round(delta / 86_400_000)}d ago`;
}

function ReceiptToolRow({ tool }: { tool: ReceiptTool }) {
  const duration = formatDuration(tool.durationMs);
  return (
    <li className="run-receipt-tool">
      <span className="run-receipt-tool-main">
        {tool.status === "ok" ? (
          <CheckCircle2 className="run-receipt-icon ok" aria-hidden />
        ) : (
          <CircleAlert className="run-receipt-icon error" aria-hidden />
        )}
        <span className="min-w-0">
          <span className="run-receipt-tool-name">{tool.displayName}</span>
          <span className="run-receipt-tool-source">{tool.sourceLabel}</span>
        </span>
      </span>
      {duration ? <span className="run-receipt-tool-duration">{duration}</span> : null}
    </li>
  );
}

export function RunReceipt({
  runId,
  parts,
  enabled = true,
}: {
  runId?: string | null;
  parts: UIMessage["parts"];
  enabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const fallbackTools = useMemo(() => toolsFromMessageParts(parts), [parts]);
  // The receipt is only fetched once the user expands it: the collapsed
  // summary is rendered from the message parts, so eager fetching every
  // assistant message would fire up to ~100 parallel receipt GETs when a
  // long conversation loads.
  const receiptQuery = useQuery({
    queryKey: ["agent-run-receipt", runId],
    queryFn: async ({ signal }) => receiptSchema.parse(await apiFetch(`/api/agent/runs/${runId}/receipt`, { signal })),
    enabled: enabled && open && Boolean(runId),
    staleTime: 60_000,
  });

  const tools = receiptQuery.data?.tools.length ? receiptQuery.data.tools : fallbackTools;
  const latencyMs = receiptQuery.data?.latencyMs ?? null;
  const showLatency = latencyMs !== null && latencyMs > 0;

  if (tools.length === 0 && !showLatency) return null;

  const okCount = tools.filter((tool) => tool.status === "ok").length;
  const summary =
    tools.length === 0
      ? "Run details"
      : `${tools.length} tool${tools.length === 1 ? "" : "s"} · ${okCount} succeeded`;

  return (
    <div className="run-receipt">
      <button
        type="button"
        className={cn("run-receipt-toggle", open && "is-open")}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Wrench className="size-3.5 shrink-0 opacity-70" aria-hidden />
        <span className="run-receipt-summary">{summary}</span>
        {showLatency ? (
          <span className="run-receipt-latency">
            <Clock3 className="size-3" aria-hidden />
            {formatDuration(latencyMs)}
          </span>
        ) : null}
        {receiptQuery.isFetching ? <LoaderCircle className="size-3.5 animate-spin opacity-60" aria-hidden /> : null}
        <ChevronDown className="run-receipt-chevron" aria-hidden />
      </button>
      {open ? (
        <div className="run-receipt-panel">
          {receiptQuery.data?.connections.length ? (
            <p className="run-receipt-sources">
              Sources:{" "}
              {receiptQuery.data.connections.map((connection) => connection.label).join(", ")}
            </p>
          ) : null}
          {tools.length > 0 ? (
            <ul className="run-receipt-tools">
              {tools.map((tool, index) => (
                <ReceiptToolRow key={`${tool.toolName}-${index}`} tool={tool} />
              ))}
            </ul>
          ) : (
            <p className="run-receipt-empty">No tools recorded for this reply.</p>
          )}
          {receiptQuery.data ? (
            <p className="run-receipt-meta">
              {receiptQuery.data.modelId}
              {receiptQuery.data.status !== "completed" ? ` · ${receiptQuery.data.status}` : ""}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const connectionUsageSchema = z.object({
  connectionId: z.string(),
  runsThisWeek: z.number().int().nonnegative(),
  callsThisWeek: z.number().int().nonnegative(),
  successRate: z.number().min(0).max(1).nullable(),
  lastUsedAt: z.string().nullable(),
  topTool: z.string().nullable(),
});

export function ConnectionUsageStrip({
  usage,
}: {
  usage: z.infer<typeof connectionUsageSchema> | undefined;
}) {
  if (!usage || (usage.runsThisWeek === 0 && usage.callsThisWeek === 0)) {
    return <p className="connection-usage-strip muted">No agent usage this week</p>;
  }

  const success =
    usage.successRate !== null ? `${Math.round(usage.successRate * 100)}% success` : null;
  const lastUsed = formatRelativeTime(usage.lastUsedAt);

  return (
    <p className="connection-usage-strip">
      <span>
        {usage.runsThisWeek} run{usage.runsThisWeek === 1 ? "" : "s"} · {usage.callsThisWeek} call
        {usage.callsThisWeek === 1 ? "" : "s"} this week
      </span>
      {success ? <span>{success}</span> : null}
      {usage.topTool ? <span>Top: {usage.topTool}</span> : null}
      {lastUsed ? <span>Last used {lastUsed}</span> : null}
    </p>
  );
}
