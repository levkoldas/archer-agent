import { apiError } from "@/lib/api-errors";
import { researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    const session = await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    return researchPublicResponse(request, await equityResearchReads.overview(securityId, session.user.id));
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/overview" });
  }
}
