import { A2A_TASK_STATE_SCHEMA } from "@robinhood-agent/a2a";
import { listOwnedTasks, type A2aTaskRow } from "@robinhood-agent/a2a/internal";
import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const querySchema = z.object({
  direction: z.enum(["inbound", "outbound"]).optional(),
  state: A2A_TASK_STATE_SCHEMA.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(64).optional(),
});

/** User-facing A2A task/activity management (§17.5). Scoped by the Archer
 *  user, never by raw task ids. */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const url = new URL(request.url);
    const query = querySchema.parse(Object.fromEntries(url.searchParams));
    const { rows, nextCursor } = await listOwnedTasks({
      userId: session.user.id, direction: query.direction, state: query.state, cursor: query.cursor, pageSize: query.limit,
    });
    return Response.json(
      {
        tasks: rows.map(publicTask),
        nextCursor,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error, { route: "/api/a2a/tasks" });
  }
}

function publicTask(task: A2aTaskRow) {
  return {
    id: task.id,
    localTaskId: task.localTaskId,
    direction: task.direction,
    skillId: task.skillId,
    state: task.state,
    stateRevision: task.stateRevision,
    contextId: task.contextId,
    submittedAt: task.submittedAt.toISOString(),
    startedAt: task.startedAt?.toISOString() ?? null,
    terminalAt: task.terminalAt?.toISOString() ?? null,
    failureCode: task.failureCode,
    failureDetail: task.failureDetail,
    connectionId: task.connectionId,
    remoteTaskId: task.remoteTaskId,
  };
}
