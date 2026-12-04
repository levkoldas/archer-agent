import type { Task } from "@a2a-js/sdk";
import { ContentTypeNotSupportedError, ExtensionSupportRequiredError, InvalidAgentResponseError, RequestMalformedError,
  TaskNotFoundError, UnsupportedOperationError, VersionNotSupportedError } from "@a2a-js/sdk/errors";
import { getEnv } from "@robinhood-agent/config";
import { db } from "@robinhood-agent/db";
import { getQueue, jobNames, queueNames, syncA2aRemoteTaskJobId } from "@robinhood-agent/queue";
import { classifyRemoteError, httpStatusFromError, RemoteBoundaryError } from "@robinhood-agent/remote-security";
import { createA2aClient } from "./client-factory.js";
import { A2aError } from "./errors.js";
import { assertOutboundConnectionCurrent, credentialHeadersFor, reviewedOutboundInterface } from "./outbound-client.js";
import { getAgentConnectionById } from "./repository.js";
import { sanitizeTaskSnapshot, type OutboundTaskSnapshot } from "./result-sanitizer.js";
import { getTaskForWorker, lockTask, statusEvent, storeOutboundTaskOutput, writeTaskEvents, type A2aTaskRow,
  type A2aTaskTransaction } from "./task-repository.js";
import { canObserveOutboundState, isInterruptedState, isTerminalState } from "./task-state.js";

const POLL_INTERVAL_MS = 30_000;

/** Reconcile a reviewed remote task snapshot; polling does not observe every transition. */
export async function processRemoteTaskSync(input: {
  taskId: string;
  expectedStateRevision: string;
}): Promise<void> {
  const task = await getTaskForWorker(input.taskId);
  if (!task || task.direction !== "outbound" || !task.userId || task.tenantId !== task.userId ||
      !task.connectionId || !task.remoteTaskId || isTerminalState(task.state) ||
      String(task.stateRevision) !== input.expectedStateRevision || task.failureCode || expired(task)) return;

  const connection = await getAgentConnectionById(task.connectionId);
  if (!connection || connection.userId !== task.userId || connection.deletedAt) {
    await recordSyncFailure(task, new A2aError("a2a_connection_not_found", { status: 404 }));
    return;
  }

  let remote: Task;
  try {
    const selected = await reviewedOutboundInterface(connection, task.requestMetadata["remoteInterfaceFingerprint"]);
    const headers = await credentialHeadersFor(connection);
    let httpStatus: number | null = null;
    const client = await createA2aClient({
      interfaceUrl: selected.url, interfaceOrigin: selected.origin, binding: selected.binding,
      tenant: selected.tenant, label: connection.label, headers, onHttpErrorStatus: (status) => { httpStatus = status; },
    });
    await assertOutboundConnectionCurrent(connection);
    const remaining = task.retentionExpiresAt ? task.retentionExpiresAt.getTime() - Date.now() : Infinity;
    if (remaining <= 0) return;
    const deadline = AbortSignal.timeout(Math.min(remaining, getEnv().A2A_BLOCKING_REQUEST_TIMEOUT_MS));
    try {
      remote = await client.getTask({ tenant: selected.tenant ?? "", id: task.remoteTaskId, historyLength: 1 }, { signal: deadline });
      deadline.throwIfAborted();
    } catch (error) {
      throw classifyTaskPollError(deadline.aborted ? deadline.reason : error, httpStatus);
    }
  } catch (error) {
    const failure = error instanceof RemoteBoundaryError ? classifyTaskPollError(error) : error;
    if (!(failure instanceof A2aError)) throw failure;
    const recorded = await recordSyncFailure(task, failure);
    if (recorded && failure.retryable) throw failure;
    return;
  }

  let snapshot: OutboundTaskSnapshot;
  try {
    snapshot = sanitizeTaskSnapshot(remote, task.contextId, task.remoteTaskId);
  } catch (error) {
    if (!(error instanceof A2aError)) throw error;
    await recordSyncFailure(task, error);
    return;
  }
  const updated = await withCurrentTask(task, async (tx, current) => {
    // A stale submitted snapshot must not roll back known progress.
    if (!canObserveOutboundState(current.state, snapshot.state)) return writeTaskEvents(tx, current, []);
    const stateChanged = snapshot.state !== current.state;
    const now = new Date();
    const events = isTerminalState(snapshot.state) ? await storeOutboundTaskOutput(tx, current, snapshot) : [];
    if (stateChanged) events.push(statusEvent(current, snapshot.state));
    return writeTaskEvents(tx, current, events, {
      state: snapshot.state,
      startedAt: current.startedAt ?? (snapshot.state === "submitted" ? null : now),
      interruptedAt: isInterruptedState(snapshot.state) ? (stateChanged ? now : current.interruptedAt ?? now) : null,
      failureCode: null, failureDetail: null,
    });
  });
  if (updated && !isTerminalState(updated.state)) await scheduleNextSync(updated);
}

function expired(task: A2aTaskRow, offset = 0): boolean {
  return task.retentionExpiresAt !== null && task.retentionExpiresAt.getTime() <= Date.now() + offset;
}

async function recordSyncFailure(task: A2aTaskRow, error: A2aError) {
  return withCurrentTask(task, async (tx, current) => {
    if (current.updatedAt.getTime() !== task.updatedAt.getTime()) return;
    return writeTaskEvents(tx, current, [], error.retryable ? {} : {
      failureCode: error.code,
      failureDetail: error.message,
    });
  });
}

async function withCurrentTask(
  observed: A2aTaskRow,
  update: (tx: A2aTaskTransaction, task: A2aTaskRow) => Promise<A2aTaskRow | undefined>,
) {
  try {
    return await db.transaction(async (tx) => {
      const task = await lockTask(tx, observed.id);
      if (task.stateRevision !== observed.stateRevision || task.tenantId !== observed.tenantId || task.userId !== observed.userId ||
          task.connectionId !== observed.connectionId || task.remoteTaskId !== observed.remoteTaskId || expired(task)) return;
      return update(tx, task);
    });
  } catch (error) {
    if (error instanceof A2aError && error.code === "a2a_task_not_found") return; // Concurrent retention purge.
    throw error;
  }
}

/** Translate only bounded outcome information; never retain SDK response bodies. */
export function classifyTaskPollError(error: unknown, httpStatus: number | null = null): A2aError {
  const boundary = classifyRemoteError(error);
  const status = httpStatus ?? httpStatusFromError(error);
  if (boundary.code === "remote_request_timed_out" || status === 408) {
    return new A2aError("a2a_remote_timeout", { status: 504, retryable: true });
  }
  if (error instanceof TaskNotFoundError || boundary.code === "remote_not_found" || status === 404 || status === 410) {
    return new A2aError("a2a_task_not_found", { status: 404 });
  }
  if (boundary.code === "remote_unauthorized" || boundary.code === "remote_forbidden" || status === 401 || status === 403) {
    return new A2aError("a2a_connection_unauthorized", { status: status === 401 ? 401 : 403 });
  }
  if (boundary.code === "remote_rate_limited" || status === 429) {
    return new A2aError("a2a_rate_limited", { status: 429, retryable: true });
  }
  if (error instanceof UnsupportedOperationError || error instanceof VersionNotSupportedError ||
      error instanceof ExtensionSupportRequiredError || error instanceof ContentTypeNotSupportedError || status === 405 || status === 501) {
    return new A2aError("a2a_unsupported_operation", { status: 501 });
  }
  if (error instanceof InvalidAgentResponseError || error instanceof RequestMalformedError ||
      (status !== null && status >= 400 && status < 500 && status !== 425) || boundary.code !== "remote_server_unavailable") {
    return new A2aError("a2a_remote_result_unsafe", { status: 502 });
  }
  return new A2aError("a2a_remote_unavailable", { status: 502, retryable: true });
}

async function scheduleNextSync(task: A2aTaskRow): Promise<void> {
  if (expired(task, POLL_INTERVAL_MS)) return;
  const expected = String(task.stateRevision);
  await getQueue(queueNames.a2aRemoteTaskSync).add(
    jobNames.syncA2aRemoteTask,
    { taskId: task.id, expectedStateRevision: expected },
    // A same-revision poll must not reuse the active job's ID.
    { jobId: `${syncA2aRemoteTaskJobId(task.id, expected)}-poll-${Math.floor(Date.now() / POLL_INTERVAL_MS)}`,
      delay: POLL_INTERVAL_MS, attempts: 8, backoff: { type: "exponential", delay: POLL_INTERVAL_MS },
      removeOnComplete: true, removeOnFail: true },
  );
}
