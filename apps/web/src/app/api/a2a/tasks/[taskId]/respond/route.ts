import { resumeOwnedTask } from "@robinhood-agent/a2a/internal";
import { z } from "zod";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ taskId: z.uuid() });
const bodySchema = z.object({ response: z.string().trim().min(1).max(16_384) }).strict();
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const session = await requireSession(request);
    const { taskId } = paramsSchema.parse(await context.params);
    const { response } = await parseJsonRequest(request, bodySchema, { maxBytes: 100_000 });
    await resumeOwnedTask(session.user.id, taskId, response);
    return Response.json({ ok: true });
  } catch (error) {
    return apiError(error, { route: "/api/a2a/tasks/[taskId]/respond" });
  }
}
