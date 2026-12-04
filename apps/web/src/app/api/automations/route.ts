import { z } from "zod";
import {
  automationDefinitionSchema,
  createAutomation,
  listAutomations,
  parseAutomationDefinition,
} from "@robinhood-agent/automations";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { toAutomationView } from "@/lib/automation-public-view";
import { automationMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const name = z.string().trim().min(1).max(160);
const createSchema = z.union([
  z.strictObject({ name, naturalLanguage: z.string().trim().min(1).max(4000) }),
  z.strictObject({ name, definition: automationDefinitionSchema }),
]);
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const automations = await listAutomations(session.user.id);
    return Response.json({ automations: automations.map(toAutomationView) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

/**
 * Create an automation (§12.2). Either a validated structured definition or a
 * natural-language request that is translated once by the structure-parser
 * model; every definition is then validated deterministically.
 */
export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(automationMutationLimiter, `automation:${session.user.id}`);
    const input = await parseJsonRequest(request, createSchema, { maxBytes: 128 * 1024, source: "automation_create" });
    const definition = "definition" in input ? input.definition : await parseAutomationDefinition(input.naturalLanguage);
    const automation = await createAutomation(session.user.id, {
      name: input.name,
      definition,
    });
    return Response.json({ automation: toAutomationView(automation) }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
