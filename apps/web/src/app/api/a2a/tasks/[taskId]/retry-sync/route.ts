import { retryOwnedTaskSync } from "@robinhood-agent/a2a/internal";
import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ taskId: z.uuid() });
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const session = await requireSession(request);
    const { taskId } = paramsSchema.parse(await context.params);
    await retryOwnedTaskSync(session.user.id, taskId);
    return Response.json({ ok: true });
  } catch (error) {
    return apiError(error, { route: "/api/a2a/tasks/[taskId]/retry-sync" });
  }
}
