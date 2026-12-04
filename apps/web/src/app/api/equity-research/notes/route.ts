import { z } from "zod";
import { equityNoteInputSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson, parseResearchQuery } from "@/lib/equity-research-api";
import { equityResearchRepository, researchPrivateResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const querySchema = z.object({ securityId: z.string().uuid() });
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const { securityId } = parseResearchQuery(request, querySchema);
    return researchPrivateResponse({ items: await equityResearchRepository.listNotes(session.user.id, securityId) });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/notes" });
  }
}
export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const input = await parseResearchJson(request, equityNoteInputSchema);
    return researchPrivateResponse(await equityResearchRepository.saveNote(session.user.id, input), { status: 201 });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/notes" });
  }
}
