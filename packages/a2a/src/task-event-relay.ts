import { once } from "node:events";
import { Role, type StreamResponse, type TaskArtifactUpdateEvent, type TaskStatusUpdateEvent } from "@a2a-js/sdk";
import { getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { getCacheRedis, getReadCacheRedis } from "@robinhood-agent/queue";
import { A2aError } from "./errors.js";
import { a2aEventNotificationSchema } from "./schemas.js";
import { getTaskForWorker, isDeliverableTaskEvent, listTaskEventsAfter, type A2aTaskEventRow, type A2aTaskRow } from "./task-repository.js";
import { isInterruptedState, isTerminalState } from "./task-state.js";
import { sdkTaskState } from "./task-store.js";

const log = createLogger({ component: "a2a-task-relay" });
const BATCH_SIZE = 16;
const POLL_MS = 2_000;
const PUBLISH_READY_MS = 150;

function taskChannel(taskId: string): string {
  return `rhac:a2a:task:${taskId}`;
}

/** Cache pubsub is only a wakeup. PostgreSQL remains the source of truth. */
export async function notifyTaskChannel(task: Pick<A2aTaskRow, "id" | "eventSequence" | "stateRevision">): Promise<void> {
  try {
    const redis = getReadCacheRedis();
    if (redis.status !== "ready") await once(redis, "ready", { signal: AbortSignal.timeout(PUBLISH_READY_MS) });
    await redis.publish(taskChannel(task.id), JSON.stringify({
      taskId: task.id, sequence: String(task.eventSequence), stateRevision: String(task.stateRevision),
    }));
  } catch (error) {
    log.warn({ err: error }, "A2A wakeup publish failed; observers will poll");
  }
}

export function observeTaskNotifications(taskId: string, wake: (sequence: number) => void): () => void {
  const channel = taskChannel(taskId);
  const subscriber = getCacheRedis().duplicate({ connectTimeout: 1_000, commandTimeout: 1_000 });
  let closed = false;
  const onMessage = (receivedChannel: string, message: string) => {
    if (receivedChannel !== channel || message.length > 256) return;
    let data: unknown;
    try {
      data = JSON.parse(message);
    } catch {
      return; // An invalid cache notification is not a durable event.
    }
    const parsed = a2aEventNotificationSchema.safeParse(data);
    if (parsed.success && parsed.data.taskId === taskId) {
      const sequence = Number(parsed.data.sequence);
      if (Number.isSafeInteger(sequence)) wake(sequence);
    }
  };
  subscriber.on("message", onMessage);
  subscriber.on("error", (error) => {
    if (!closed) log.debug({ err: error }, "A2A wakeup connection unavailable");
  });
  void subscriber.subscribe(channel).catch((error: unknown) => {
    if (!closed) log.warn({ err: error }, "A2A wakeup subscription failed; observer will poll");
  });
  return () => {
    closed = true;
    subscriber.off("message", onMessage);
    subscriber.disconnect();
  };
}

/** Starts at the snapshot's exclusive cursor. Pulls the next bounded batch only when consumed. */
export async function* relayTaskEvents(
  task: A2aTaskRow, signal?: AbortSignal, stopOnInterruption = false, idleMs = getEnv().A2A_STREAM_IDLE_TIMEOUT_MS,
): AsyncGenerator<StreamResponse, void, undefined> {
  if (isTerminalState(task.state) || (stopOnInterruption && isInterruptedState(task.state)) || signal?.aborted) return;
  let cursor = task.eventSequence;
  let observed = cursor;
  let wake: (() => void) | undefined;
  let lastActivity = Date.now();
  const stop = observeTaskNotifications(task.id, (sequence) => {
    if (sequence <= observed) return;
    observed = sequence;
    wake?.();
  });
  const abort = () => wake?.();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    while (!signal?.aborted) {
      const before = observed;
      const head = await getTaskForWorker(task.id);
      if (!head || signal?.aborted) return;
      const events = await listTaskEventsAfter(task.id, cursor, BATCH_SIZE);
      if (signal?.aborted) return;
      for (const event of events) {
        if (signal?.aborted) return;
        cursor = event.sequence;
        const response = taskEventResponse(event);
        if (!response) {
          if (isDeliverableTaskEvent(event)) {
            log.error({ taskId: task.id, cursor }, "Invalid persisted A2A task event");
            throw new A2aError("a2a_internal_error", { status: 500 });
          }
          continue;
        }
        lastActivity = Date.now();
        yield response;
        if (event.eventType === "status_update" && event.stateAfter &&
            (isTerminalState(event.stateAfter) || (stopOnInterruption && isInterruptedState(event.stateAfter)))) return;
      }
      if (events.length === BATCH_SIZE) continue;
      if (isTerminalState(head.state)) {
        log.warn({ taskId: task.id, cursor }, "terminal A2A task is missing its status event");
        return;
      }
      if (stopOnInterruption && isInterruptedState(head.state)) return;
      const idleRemaining = idleMs - (Date.now() - lastActivity);
      if (idleRemaining <= 0) return;
      if (observed > before && observed > cursor) continue;
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(() => wake?.(), Math.min(POLL_MS, idleRemaining));
      wake = () => {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      };
      if (signal?.aborted) wake();
      await promise;
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    stop();
  }
}

export function taskEventResponse(event: A2aTaskEventRow): StreamResponse | undefined {
  const { payload, stateAfter } = event;
  if (!isDeliverableTaskEvent(event) || !payload || typeof payload !== "object") return undefined;
  const { taskId, contextId, timestamp } = payload;
  if (typeof taskId !== "string" || typeof contextId !== "string") return undefined;
  if (event.eventType === "artifact_update") {
    const artifact = payload["artifact"] as TaskArtifactUpdateEvent["artifact"];
    if (!artifact || typeof artifact.artifactId !== "string" || !Array.isArray(artifact.parts)) return undefined;
    return { payload: { $case: "artifactUpdate", value: { taskId, contextId, artifact,
      append: payload["append"] === true, lastChunk: payload["lastChunk"] === true, metadata: {} } } };
  }
  const status = { state: sdkTaskState(stateAfter ?? ""),
    message: undefined, timestamp: typeof timestamp === "string" ? timestamp : event.createdAt.toISOString() };
  if (event.eventType === "task_created") {
    return { payload: { $case: "task", value: { id: taskId, contextId, status, history: [], artifacts: [], metadata: {} } } };
  }
  const detail = payload["detail"];
  const statusWithMessage: TaskStatusUpdateEvent["status"] = typeof detail !== "string" ? status : { ...status, message: {
    messageId: event.id, taskId, contextId, role: Role.ROLE_AGENT, parts: [{ content: { $case: "text", value: detail },
      filename: "", mediaType: "text/plain", metadata: {} }], metadata: {}, extensions: [], referenceTaskIds: [],
  } };
  return { payload: { $case: "statusUpdate", value: { taskId, contextId, status: statusWithMessage, metadata: {} } } };
}
