import { apiError } from "@/lib/api-errors";
import { researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    const overview = await equityResearchReads.overview(securityId);
    return researchPublicResponse(request, { data: overview.data.security, meta: overview.meta });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId" });
  }
}
