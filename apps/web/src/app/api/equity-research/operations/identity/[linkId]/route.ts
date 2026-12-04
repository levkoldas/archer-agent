import { z } from "zod";
import { equityResearchJobIds, getQueue, jobNames, queueNames } from "@robinhood-agent/queue";
import { equityIdentityDecisionSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson } from "@/lib/equity-research-api";
import {
  equityResearchRepository,
  requireEquityResearchAdmin,
  researchPrivateResponse,
} from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const paramsSchema = z.object({ linkId: z.string().uuid() });
export async function PATCH(request: Request, context: { params: Promise<{ linkId: string }> }) {
  try {
    const session = await requireSession(request);
    requireEquityResearchAdmin(session.user.id);
    const { linkId } = paramsSchema.parse(await context.params);
    const input = await parseResearchJson(request, equityIdentityDecisionSchema);
    const securityId = await equityResearchRepository.setManualIdentityDecision({
      actor: session.user.id,
      linkId,
      securityId: input.securityId,
      reason: input.reason,
      ...(input.candidateId !== undefined ? { candidateId: input.candidateId } : {}),
      ...(input.adrRatio !== undefined ? { adrRatio: input.adrRatio } : {}),
      ...(input.adrQuoteBasis !== undefined ? { adrQuoteBasis: input.adrQuoteBasis } : {}),
      ...(input.sharesBasis !== undefined ? { sharesBasis: input.sharesBasis } : {}),
    });
    if (input.securityId || input.candidateId) {
      await getQueue(queueNames.equityResearch).add(
        jobNames.equityResearchMetricsRebuild,
        { securityId },
        {
          jobId: equityResearchJobIds.metrics(securityId, `identity-review-${Date.now()}`),
          attempts: 4,
          backoff: { type: "equity-research" },
          removeOnComplete: { age: 86_400, count: 5_000 },
          removeOnFail: { age: 1_209_600, count: 10_000 },
        },
      );
    }
    return researchPrivateResponse({ accepted: true, linkId, securityId });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/operations/identity/:linkId" });
  }
}
