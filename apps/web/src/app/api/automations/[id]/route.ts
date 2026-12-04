import { z } from "zod";
import {
  automationDefinitionSchema,
  getAutomation,
  setAutomationStatus,
  updateAutomation,
} from "@robinhood-agent/automations";
import { NotFound } from "@robinhood-agent/shared";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { toAutomationView } from "@/lib/automation-public-view";
import { automationMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
const patchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  definition: automationDefinitionSchema.optional(),
  naturalLanguage: z.string().trim().min(1).max(4000).optional(),
}).strict().superRefine(({ name, naturalLanguage, definition }, ctx) => {
  if ((!name && !naturalLanguage && !definition) || (naturalLanguage && definition)) {
    ctx.addIssue({ code: "custom", message: "Provide a name or exactly one automation definition" });
  }
});
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const automation = await getAutomation(session.user.id, id);
    if (!automation) throw new NotFound("Automation was not found");
    return Response.json({ automation: toAutomationView(automation) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(automationMutationLimiter, `automation:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    const input = await parseJsonRequest(request, patchSchema, { maxBytes: 128 * 1024, source: "automation_update" });
    const automation = await updateAutomation(session.user.id, id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.definition ? { definition: input.definition } : {}),
      ...(input.naturalLanguage !== undefined ? { naturalLanguage: input.naturalLanguage } : {}),
    });
    return Response.json({ automation: toAutomationView(automation) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(automationMutationLimiter, `automation:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    await setAutomationStatus(session.user.id, id, "disabled");
    return Response.json({ disabled: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
