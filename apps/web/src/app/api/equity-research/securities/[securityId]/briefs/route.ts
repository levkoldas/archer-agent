import { z } from "zod";
import { ModelRegistryService } from "@robinhood-agent/agent";
import { loadProviderFile } from "@robinhood-agent/config";
import { enqueueEquityResearchBrief } from "@robinhood-agent/queue";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson, researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchBriefs, researchPrivateResponse } from "@/lib/equity-research";
import { consumeOrThrow, equityResearchBriefLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const inputSchema = z.object({ kind: z.enum(["deterministic", "generated"]).default("deterministic") });

export async function POST(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    const session = await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    const { kind } = await parseResearchJson(request, inputSchema);
    if (kind === "deterministic") {
      return researchPrivateResponse(await equityResearchBriefs.deterministicBrief(session.user.id, securityId), {
        status: 201,
      });
    }
    const { resolved } = new ModelRegistryService(loadProviderFile()).configured({
      structuredOutputs: true,
      minContextWindow: 16_000,
    });
    const brief = await equityResearchBriefs.queueGeneratedBrief({
      userId: session.user.id,
      reference: securityId,
      provider: resolved.providerId,
      modelAlias: resolved.modelAlias,
      modelId: resolved.model.upstreamModelId,
      authorizeEnqueue: () => consumeOrThrow(equityResearchBriefLimiter, session.user.id),
      enqueue: enqueueEquityResearchBrief,
    });
    return researchPrivateResponse(brief, { status: brief.status === "available" ? 200 : 202 });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/briefs" });
  }
}
