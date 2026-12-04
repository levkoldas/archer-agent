import { getEnv } from "@robinhood-agent/config";
import { ValidationFailed, equityCompareInputSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = await parseResearchJson(request, equityCompareInputSchema);
    const configuredLimit = getEnv().EQUITY_RESEARCH_MAX_COMPARE_SECURITIES;
    if (input.securityIds.length > configuredLimit) {
      throw new ValidationFailed(`Compare supports at most ${configuredLimit} securities in this deployment`);
    }
    return researchPublicResponse(request, await equityResearchReads.compare(input));
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/compare" });
  }
}
