import { equityWatchlistCreateSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson } from "@/lib/equity-research-api";
import { equityResearchRepository, researchPrivateResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    return researchPrivateResponse({ items: await equityResearchRepository.listWatchlists(session.user.id) });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/watchlists" });
  }
}
export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const { name } = await parseResearchJson(request, equityWatchlistCreateSchema);
    return researchPrivateResponse(await equityResearchRepository.createWatchlist(session.user.id, name), { status: 201 });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/watchlists" });
  }
}
