import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { parseResearchQuery, researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) });

export async function GET(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    const { limit } = parseResearchQuery(request, querySchema);
    return researchPublicResponse(request, await equityResearchReads.events(securityId, limit));
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/events" });
  }
}
