import { Role, TaskState, type ListTasksRequest, type ListTasksResponse, type Message, type Part, type Task } from "@a2a-js/sdk";
import type { ServerCallContext } from "@a2a-js/sdk/server";
import { getEnv } from "@robinhood-agent/config";
import { db } from "@robinhood-agent/db";
import { z } from "zod";
import { A2aError } from "./errors.js";
import type { A2aPrincipalContext } from "./principal-context.js";
import { getScopedTask, listScopedTasks, listTaskArtifacts, listTaskMessages, taskEventCursor,
  type A2aTaskRow, type A2aTaskTransaction } from "./task-repository.js";
import { normalizedState } from "./task-state.js";

export const PRINCIPAL_CONTEXT_KEY = "archer.a2a.principal";

export function principalFromContext(context: ServerCallContext): A2aPrincipalContext {
  const principal = context.state.get(PRINCIPAL_CONTEXT_KEY) as A2aPrincipalContext | undefined;
  if (!principal) throw new A2aError("a2a_unauthorized", { status: 401 });
  return principal;
}

export function sdkTaskState(state: string): TaskState {
  switch (state) {
    case "submitted": return TaskState.TASK_STATE_SUBMITTED;
    case "working": return TaskState.TASK_STATE_WORKING;
    case "completed": return TaskState.TASK_STATE_COMPLETED;
    case "failed": return TaskState.TASK_STATE_FAILED;
    case "canceled": return TaskState.TASK_STATE_CANCELED;
    case "input_required": return TaskState.TASK_STATE_INPUT_REQUIRED;
    case "rejected": return TaskState.TASK_STATE_REJECTED;
    case "auth_required": return TaskState.TASK_STATE_AUTH_REQUIRED;
    default: return TaskState.TASK_STATE_UNSPECIFIED;
  }
}

export function taskSummary(row: A2aTaskRow): Task {
  return { id: row.localTaskId, contextId: row.contextId,
    status: { state: sdkTaskState(row.state), message: undefined, timestamp: row.updatedAt.toISOString() },
    artifacts: [], history: [], metadata: {} };
}

export function historyLimit(requested?: number): number {
  const limit = getEnv().A2A_MAX_HISTORY_MESSAGES;
  if (requested === undefined) return limit;
  if (!Number.isInteger(requested) || requested < 0) throw new A2aError("a2a_malformed_request");
  return Math.min(requested, limit);
}

export async function loadTaskSnapshot(
  context: A2aPrincipalContext,
  taskId: string,
  requested?: number,
): Promise<{ row: A2aTaskRow; task: Task }> {
  const limit = historyLimit(requested);
  return db.transaction(async (tx) => {
    const row = await getScopedTask({ principalId: context.principalId, tenantId: context.tenantId, taskId }, tx);
    row.eventSequence = await taskEventCursor(row, tx);
    return { row, task: await projectTask(row, limit, true, tx) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

const statusTimestampSchema = z.iso.datetime({ offset: true });

export async function listTaskSnapshots(context: A2aPrincipalContext, params: ListTasksRequest): Promise<ListTasksResponse> {
  const requested = params.pageSize ?? 50;
  if (!Number.isInteger(requested) || requested < 1 || requested > 100) throw new A2aError("a2a_malformed_request");
  const pageSize = Math.min(requested, getEnv().A2A_MAX_PAGE_SIZE);
  const limit = historyLimit(params.historyLength ?? 0);
  const state = params.status ? normalizedState(TaskState[params.status] ?? "") : undefined;
  let timestamp: string | undefined;
  if (params.statusTimestampAfter) {
    const input = params.statusTimestampAfter;
    const epoch = Date.parse(input);
    if (!statusTimestampSchema.safeParse(input).success || !Number.isFinite(epoch)) {
      throw new A2aError("a2a_malformed_request", { detail: "Invalid status timestamp." });
    }
    const utc = new Date(epoch).toISOString();
    if (utc.length !== 24 || utc.startsWith("0000-")) {
      throw new A2aError("a2a_malformed_request", { detail: "Status timestamp is outside the supported range." });
    }
    // Normalize the offset without throwing away sub-millisecond filter precision.
    timestamp = `${utc.slice(0, -1)}${/\.(\d+)/.exec(input)?.[1]?.slice(3) ?? ""}Z`;
  }
  return db.transaction(async (tx) => {
    const { rows, nextCursor, totalSize } = await listScopedTasks({
      principalId: context.principalId, tenantId: context.tenantId, pageSize,
      ...(state ? { state } : {}), ...(params.contextId ? { contextId: params.contextId } : {}),
      ...(params.pageToken ? { cursor: params.pageToken } : {}), ...(timestamp ? { statusTimestampAfter: timestamp } : {}),
    }, tx);
    const tasks = await Promise.all(rows.map((row) => projectTask(row, limit, params.includeArtifacts === true, tx)));
    return { tasks, nextPageToken: nextCursor ?? "", pageSize, totalSize };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

async function projectTask(row: A2aTaskRow, limit: number, includeArtifacts: boolean, tx: A2aTaskTransaction): Promise<Task> {
  const task = taskSummary(row);
  if (limit > 0) {
    const messages = await listTaskMessages(row.id, limit, tx);
    task.history = messages.map((message): Message => ({
      messageId: message.messageId, contextId: row.contextId, taskId: row.localTaskId,
      role: message.role === "agent" ? Role.ROLE_AGENT : Role.ROLE_USER,
      parts: message.partsJson.flatMap((part): Part[] => {
        if (!part || typeof part !== "object") return [];
        if ("kind" in part && part.kind === "text" && "text" in part && typeof part.text === "string") {
          return [{ content: { $case: "text", value: part.text }, metadata: {}, filename: "", mediaType: "text/plain" }];
        }
        if ("kind" in part && part.kind === "data" && "value" in part && part.value && typeof part.value === "object") {
          return [{ content: { $case: "data", value: part.value as Record<string, unknown> }, metadata: {}, filename: "", mediaType: "application/json" }];
        }
        return "content" in part ? [part as Part] : [];
      }), metadata: message.metadata, extensions: [], referenceTaskIds: [],
    }));
  }
  if (includeArtifacts) {
    task.artifacts = (await listTaskArtifacts(row.id, tx)).map((artifact) => ({
      artifactId: artifact.artifactId, name: artifact.name ?? "", description: artifact.description ?? "",
      parts: artifact.partsJson as Part[], metadata: {}, extensions: [],
    }));
  }
  return task;
}
