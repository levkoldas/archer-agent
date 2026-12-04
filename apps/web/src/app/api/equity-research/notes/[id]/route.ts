import { NotFound } from "@robinhood-agent/shared";
import { equityNoteInputSchema } from "@robinhood-agent/shared";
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
    const input = await parseResearchJson(request, equityNoteInputSchema);
    return researchPrivateResponse(await equityResearchRepository.saveNote(session.user.id, { id, ...input }));
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/notes/:id" });
  }
}
export async function DELETE(request: Request, context: Context) {
  try {
    const session = await requireSession(request);
    const { id } = researchIdParamsSchema.parse(await context.params);
    if (!(await equityResearchRepository.deleteNote(session.user.id, id))) throw new NotFound("Research note not found");
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/notes/:id" });
  }
}
