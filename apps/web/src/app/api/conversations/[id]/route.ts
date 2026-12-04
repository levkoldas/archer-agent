import { z } from "zod";
import {
  archiveConversation,
  renameConversation,
  requireConversation,
} from "@robinhood-agent/conversations";
import { apiError, parseApiInput, parseJsonRequest } from "@/lib/api-errors";
import { databaseText } from "@/lib/input-text";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.guid() });
const patchSchema = z.strictObject({ title: databaseText.trim().min(1).max(200) });
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, {
      code: "invalid_conversation_id",
      source: "route_params",
    });
    const conversation = await requireConversation(session.user.id, id);
    return Response.json(
      {
        conversation: {
          id: conversation.id,
          title: conversation.title,
          createdAt: conversation.createdAt.toISOString(),
          updatedAt: conversation.updatedAt.toISOString(),
          summaryText: conversation.summaryText,
          summaryThroughSequence: conversation.summaryThroughSequence,
        },
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error, { route: "/api/conversations/[id]" });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, {
      code: "invalid_conversation_id",
      source: "route_params",
    });
    const input = await parseJsonRequest(request, patchSchema, { maxBytes: 8 * 1024 });
    await renameConversation(session.user.id, id, input.title);
    return Response.json({ updated: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/conversations/[id]" });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, {
      code: "invalid_conversation_id",
      source: "route_params",
    });
    await archiveConversation(session.user.id, id);
    return new Response(null, { status: 204 });
  } catch (error) {
    return apiError(error, { route: "/api/conversations/[id]" });
  }
}
