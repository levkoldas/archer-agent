import { NotFound } from "@robinhood-agent/shared";
import { equityWatchlistItemSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson, researchIdParamsSchema } from "@/lib/equity-research-api";
import { equityResearchRepository, researchPrivateResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
async function setItem(request: Request, context: Context, present: boolean): Promise<Response> {
  try {
    const session = await requireSession(request);
    const { id } = researchIdParamsSchema.parse(await context.params);
    const { securityId } = await parseResearchJson(request, equityWatchlistItemSchema);
    if (!(await equityResearchRepository.setWatchlistItem(session.user.id, id, securityId, present))) throw new NotFound("Research watchlist not found");
    return researchPrivateResponse({ watchlistId: id, securityId, present });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/watchlists/:id/items" });
  }
}
export const POST = (request: Request, context: Context) => setItem(request, context, true);
export const DELETE = (request: Request, context: Context) => setItem(request, context, false);
