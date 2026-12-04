import { getEnv } from "@robinhood-agent/config";
import { ValidationFailed, equityScreenSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = await parseResearchJson(request, equityScreenSchema);
    const configuredLimit = getEnv().EQUITY_RESEARCH_MAX_SCREEN_RESULTS;
    if (input.limit > configuredLimit) {
      throw new ValidationFailed(`Screen pages are capped at ${configuredLimit} rows in this deployment`);
    }
    return researchPublicResponse(request, await equityResearchReads.screen(input));
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/screen" });
  }
}
