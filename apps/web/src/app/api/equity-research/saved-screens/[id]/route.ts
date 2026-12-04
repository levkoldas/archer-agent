import { NotFound } from "@robinhood-agent/shared";
import { equitySavedScreenInputSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson, researchIdParamsSchema } from "@/lib/equity-research-api";
import { equityResearchRepository, researchPrivateResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
export async function PATCH(request: Request, context: Context) {
  try {
    const session = await requireSession(request);
    const { id } = researchIdParamsSchema.parse(await context.params);
    const input = await parseResearchJson(request, equitySavedScreenInputSchema);
    return researchPrivateResponse(await equityResearchRepository.saveScreen(session.user.id, { id, ...input }));
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/saved-screens/:id" });
  }
}
export async function DELETE(request: Request, context: Context) {
  try {
    const session = await requireSession(request);
    const { id } = researchIdParamsSchema.parse(await context.params);
    if (!(await equityResearchRepository.deleteSavedScreen(session.user.id, id))) throw new NotFound("Research screen not found");
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/saved-screens/:id" });
  }
}
