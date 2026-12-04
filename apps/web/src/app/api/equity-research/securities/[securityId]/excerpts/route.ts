import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { parseResearchQuery, researchSecurityParamsSchema } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const querySchema = z
  .object({
    query: z.string().trim().min(2).max(200).optional(),
    chunkId: z.string().uuid().optional(),
    filingId: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(20).default(8),
  })
  .superRefine((input, context) => {
    if (!input.query && !input.chunkId) {
      context.addIssue({ code: "custom", path: ["query"], message: "Provide a search query or stable chunk ID" });
    }
  });
export async function GET(request: Request, context: { params: Promise<{ securityId: string }> }) {
  try {
    await requireSession(request);
    const { securityId } = researchSecurityParamsSchema.parse(await context.params);
    const query = parseResearchQuery(request, querySchema);
    return researchPublicResponse(
      request,
      await equityResearchReads.filingExcerpts(securityId, {
        limit: query.limit,
        ...(query.query !== undefined ? { query: query.query } : {}),
        ...(query.chunkId !== undefined ? { chunkId: query.chunkId } : {}),
        ...(query.filingId !== undefined ? { filingId: query.filingId } : {}),
      }),
    );
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/excerpts" });
  }
}
