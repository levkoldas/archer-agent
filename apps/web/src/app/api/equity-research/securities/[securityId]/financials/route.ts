import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { parseResearchQuery, researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const querySchema = z.object({
  statement: z.enum(["income", "balance", "cash_flow", "shares"]).default("income"),
  periodicity: z.enum(["quarter", "annual"]).default("quarter"),
  limit: z.coerce.number().int().min(1).max(20).default(12),
  currency: z.literal("reported").default("reported"),
});

export async function GET(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    const query = parseResearchQuery(request, querySchema);
    return researchPublicResponse(
      request,
      await equityResearchReads.financials(securityId, {
        statement: query.statement,
        periodicity: query.periodicity,
        limit: query.limit,
      }),
    );
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/financials" });
  }
}
