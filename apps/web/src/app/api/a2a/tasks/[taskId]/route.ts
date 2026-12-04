import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { getOwnedTask } from "@robinhood-agent/a2a/internal";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ taskId: z.uuid() });
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const session = await requireSession(request);
    const { taskId } = paramsSchema.parse(await context.params);
    const { task, messages, events } = await db.transaction(async (tx) => {
      const task = await getOwnedTask(session.user.id, taskId, tx);
      const messages = await tx.select().from(schema.a2aTaskMessage)
        .where(eq(schema.a2aTaskMessage.taskId, task.id)).orderBy(schema.a2aTaskMessage.ordinal);
      const events = await tx.select().from(schema.a2aTaskEvent)
        .where(eq(schema.a2aTaskEvent.taskId, task.id)).orderBy(schema.a2aTaskEvent.sequence);
      return { task, messages, events };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    return Response.json(
      {
        task: {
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
          cancelRequestedAt: task.cancelRequestedAt?.toISOString() ?? null,
          failureCode: task.failureCode,
          failureDetail: task.failureDetail,
          connectionId: task.connectionId,
          remoteTaskId: task.remoteTaskId,
        },
        messages: messages.map((message) => ({
          messageId: message.messageId,
          role: message.role,
          parts: message.partsJson,
          createdAt: message.createdAt.toISOString(),
        })),
        timeline: events.map((event) => ({
          sequence: event.sequence,
          eventType: event.eventType,
          stateAfter: event.stateAfter,
          createdAt: event.createdAt.toISOString(),
        })),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error, { route: "/api/a2a/tasks/[taskId]" });
  }
}
