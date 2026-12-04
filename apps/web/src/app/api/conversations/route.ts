import { createConversation, listConversations, searchConversations } from "@robinhood-agent/conversations";
import { z } from "zod";
import { apiError, parseApiInput } from "@/lib/api-errors";
import { databaseText } from "@/lib/input-text";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  q: databaseText.trim().min(1).max(200).optional(),
});

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const query = parseApiInput(querySchema, Object.fromEntries(new URL(request.url).searchParams), {
      code: "invalid_pagination",
      source: "query_params",
    });
    const conversations = query.q
      ? await searchConversations(session.user.id, query.q, query.limit)
      : await listConversations(session.user.id, query.limit);
    return Response.json({ conversations }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/conversations" });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const conversation = await createConversation(session.user.id);
    return Response.json({ conversation }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/conversations" });
  }
}
