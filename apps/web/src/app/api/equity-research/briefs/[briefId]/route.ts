import { EquityResearchError } from "@robinhood-agent/equity-research";
import { apiError } from "@/lib/api-errors";
import { researchBriefParamsSchema } from "@/lib/equity-research-api";
import { equityResearchRepository, researchPrivateResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ briefId: string }> }) {
  try {
    const session = await requireSession(request);
    const { briefId } = researchBriefParamsSchema.parse(await context.params);
    const brief = await equityResearchRepository.getBrief(session.user.id, briefId);
    if (!brief) throw new EquityResearchError("data_not_ingested", "Research brief not found");
    return researchPrivateResponse(brief);
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/briefs/:briefId" });
  }
}
