import { z } from "zod";
import { setAutomationStatus } from "@robinhood-agent/automations";
import { apiError } from "@/lib/api-errors";
import { automationMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(automationMutationLimiter, `automation:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    await setAutomationStatus(session.user.id, id, "active");
    return Response.json({ resumed: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
