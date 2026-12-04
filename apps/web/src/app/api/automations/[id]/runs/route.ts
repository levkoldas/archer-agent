import { z } from "zod";
import { getAutomation, listAutomationRuns } from "@robinhood-agent/automations";
import { NotFound } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const runs = await listAutomationRuns(session.user.id, id);
    if (runs.length === 0 && !(await getAutomation(session.user.id, id))) throw new NotFound("Automation was not found");
    return Response.json({ runs }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
