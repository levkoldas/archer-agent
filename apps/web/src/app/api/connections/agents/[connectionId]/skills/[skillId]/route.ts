import { z } from "zod";
import { a2aConnectionService } from "@robinhood-agent/a2a";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication, requireSession } from "@/lib/session";

const paramsSchema = z.object({ connectionId: z.uuid(), skillId: z.string().min(1).max(256) });
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ connectionId: string; skillId: string }> }) {
  try {
    const session = await requireSession(request);
    const { connectionId, skillId } = paramsSchema.parse(await context.params);
    const result = await a2aConnectionService.get(session.user.id, connectionId);
    const skill = result.skills.find((candidate: { skillId: string }) => candidate.skillId === skillId);
    if (!skill) return Response.json({ error: "Skill was not found" }, { status: 404 });
    return Response.json({ skill }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/agents/[connectionId]/skills/[skillId]" });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ connectionId: string; skillId: string }> }) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `a2a:${session.user.id}`);
    const { connectionId, skillId } = paramsSchema.parse(await context.params);
    const result = await a2aConnectionService.updateSkillPolicy(session.user.id, connectionId, skillId, await request.json());
    return Response.json({ skill: result }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/agents/[connectionId]/skills/[skillId]" });
  }
}
