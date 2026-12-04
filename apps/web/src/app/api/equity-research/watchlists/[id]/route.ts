import { NotFound } from "@robinhood-agent/shared";
import { equityWatchlistUpdateSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson, researchIdParamsSchema } from "@/lib/equity-research-api";
import { equityResearchRepository, researchPrivateResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  try {
    const session = await requireSession(request);
    const { id } = researchIdParamsSchema.parse(await context.params);
    const watchlist = await equityResearchRepository.getWatchlist(session.user.id, id);
    if (!watchlist) throw new NotFound("Research watchlist not found");
    return researchPrivateResponse(watchlist);
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/watchlists/:id" });
  }
}
export async function PATCH(request: Request, context: Context) {
  try {
    const session = await requireSession(request);
    const { id } = researchIdParamsSchema.parse(await context.params);
    const { name } = await parseResearchJson(request, equityWatchlistUpdateSchema);
    if (!(await equityResearchRepository.renameWatchlist(session.user.id, id, name))) throw new NotFound("Research watchlist not found");
    return researchPrivateResponse({ id, name });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/watchlists/:id" });
  }
}
export async function DELETE(request: Request, context: Context) {
  try {
    const session = await requireSession(request);
    const { id } = researchIdParamsSchema.parse(await context.params);
    if (!(await equityResearchRepository.deleteWatchlist(session.user.id, id))) throw new NotFound("Research watchlist not found");
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/watchlists/:id" });
  }
}
