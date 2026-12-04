import type { UIMessage, UIMessageStreamOnEndCallback } from "ai";
import { TRUSTED_APPROVAL_TOOLS } from "@robinhood-agent/agent";
import { finalizeGeneration, GenerationLeaseError, type GenerationRun, type GenerationTelemetry } from "@robinhood-agent/conversations";
import { createLogger } from "@robinhood-agent/logging";
import { mergeExternalToolRegistriesOrThrow, type ExternalToolRegistry } from "@robinhood-agent/mcp";

const log = createLogger({ component: "chat-run-state" });

/**
 * Final durable run state, computed once and shared by /api/chat and
 * /api/chat/resume so the two routes can never drift (§9).
 *
 * `awaiting_approval` requires a REAL durable approval: a trusted
 * application-owned propose tool whose persisted result reports
 * `status: "awaiting_approval"`. A proposal tool that failed, was denied, or
 * returned no actionable approval state finalizes as `completed` (§9.1).
 */
type ToolOutputPart = Extract<UIMessage["parts"][number], { type: `tool-${string}` }>;

function isToolOutputPart(part: UIMessage["parts"][number]): part is ToolOutputPart {
  return part.type.startsWith("tool-");
}

function completedRunState(message: UIMessage): "awaiting_approval" | "completed" {
  for (const part of message.parts) {
    if (!isToolOutputPart(part) || part.state !== "output-available" || part.preliminary === true) continue;
    if (!TRUSTED_APPROVAL_TOOLS.has(part.type.slice("tool-".length))) continue;
    const output = part.output;
    if (output && typeof output === "object" && (output as Record<string, unknown>)["status"] === "awaiting_approval") {
      return "awaiting_approval";
    }
  }
  return "completed";
}

export function finishChatRun(
  run: GenerationRun,
  signal: AbortSignal,
  ...registries: ExternalToolRegistry[]
) {
  let agentEnd: Omit<GenerationTelemetry, "externalTools"> | undefined;
  const onAgentEnd = ({ usage, steps }: Pick<GenerationTelemetry, "usage" | "steps">) => {
    agentEnd = { usage, steps, latencyMs: Math.max(0, Date.now() - run.startedAt.getTime()) };
  };
  const onStreamEnd: UIMessageStreamOnEndCallback<UIMessage> = async ({ responseMessage, isAborted, isCancelled, outcome }) => {
    // Closing an upstream connection on browser stop can surface as a
    // processing failure rather than an SDK abort chunk. A completed stream,
    // however, should not be undone by a subsequent client disconnect.
    const aborted = isAborted || isCancelled || (signal.aborted && outcome.status !== "completed");
    let assistantPersisted: boolean | null;
    try {
      const telemetry = agentEnd && {
        ...agentEnd,
        externalTools: mergeExternalToolRegistriesOrThrow(...registries),
      };
      if (aborted || outcome.status === "completed") {
        assistantPersisted = await finalizeGeneration(run, {
          status: aborted ? "aborted" : completedRunState(responseMessage),
        }, responseMessage, telemetry);
      } else {
        const failure = outcome.status === "failed" ? outcome.error : undefined;
        log.error({ err: failure, runId: run.id }, "agent response stream failed");
        assistantPersisted = await finalizeGeneration(run, {
          status: "failed",
          errorCode: "provider_stream_failed",
          errorSummary: failure instanceof Error ? failure.message.slice(0, 500) : "Agent response stream failed",
        }, responseMessage, telemetry);
      }
    } catch (error) {
      await finalizeGeneration(run, {
        status: "failed",
        errorCode: "generation_persistence",
        errorSummary: "Agent generation could not be persisted",
      });
      throw error;
    }
    if (assistantPersisted === null) throw new GenerationLeaseError("The generation no longer owns this conversation");
  };
  return { onAgentEnd, onStreamEnd };
}
