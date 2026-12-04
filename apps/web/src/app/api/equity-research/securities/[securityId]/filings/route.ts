import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { csvValues, parseResearchQuery, researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const querySchema = z.object({
  forms: csvValues.pipe(z.array(z.string().min(1).max(20)).max(20).optional()),
  category: z.enum(["fundamentals", "material_event", "proxy", "insider", "fund", "other"]).optional(),
  year: z.coerce.number().int().min(1900).max(2200).optional(),
  query: z.string().trim().max(120).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export async function GET(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    const query = parseResearchQuery(request, querySchema);
    return researchPublicResponse(
      request,
      await equityResearchReads.filings(securityId, {
        limit: query.limit,
        ...(query.forms !== undefined ? { forms: query.forms } : {}),
        ...(query.category !== undefined ? { category: query.category } : {}),
        ...(query.year !== undefined ? { year: query.year } : {}),
        ...(query.query !== undefined ? { query: query.query } : {}),
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
      }),
    );
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/filings" });
  }
}
