import { z } from "zod";
import { equityCoverageTierSchema, equitySecurityTypeSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { csvValues, parseResearchQuery } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";

const querySchema = z.object({
  query: z.string().trim().max(120).default(""),
  coverage: csvValues.pipe(z.array(equityCoverageTierSchema).max(8).optional()),
  securityTypes: csvValues.pipe(z.array(equitySecurityTypeSchema).max(12).optional()),
  sectors: csvValues.pipe(z.array(z.string().min(1).max(100)).max(20).optional()),
  profitability: z.enum(["profitable", "unprofitable", "unknown"]).optional(),
  growth: z.enum(["growing", "contracting", "flat", "unknown"]).optional(),
  valuation: z.enum(["available", "unavailable"]).optional(),
  liquidity: z.enum(["healthy", "thin", "stale", "unavailable"]).optional(),
  freshness: z.enum(["fresh", "stale", "unknown"]).optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export async function GET(request: Request) {
  try {
    await requireSession(request);
    const query = parseResearchQuery(request, querySchema);
    return researchPublicResponse(request, await equityResearchReads.universe(query));
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities" });
  }
}
