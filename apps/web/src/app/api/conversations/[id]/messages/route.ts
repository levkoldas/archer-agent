import { z } from "zod";
import { loadConversationMessagePage } from "@robinhood-agent/conversations";
import { ApiConflictError, apiError, parseApiInput } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

// Conversation identifiers are stored in PostgreSQL's UUID type. `z.guid()`
// validates that database-compatible shape without rejecting UUID variants
// that PostgreSQL accepts but RFC-strict `z.uuid()` does not.
const paramsSchema = z.object({ id: z.guid() });
const sequenceSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .refine(Number.isSafeInteger, { message: "sequence is outside the safe range" });
const querySchema = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(200).optional(),
    cursor: z.union([z.literal("0").transform(() => 0), sequenceSchema]).optional(),
    before: sequenceSchema.optional(),
  })
  .refine((query) => query.cursor === undefined || query.before === undefined, {
    message: "cursor and before cannot be combined",
    path: ["cursor"],
  });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cursor-paginated messages (§16.2). `before=<sequence>` returns the window of
 * older messages with `prevCursor`; `cursor=<sequence>` pages forward with
 * `nextCursor`. A deleted cursor anchor requires restarting from the latest page.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, {
      code: "invalid_conversation_id",
      source: "route_params",
    });
    const query = parseApiInput(querySchema, Object.fromEntries(new URL(request.url).searchParams), {
      code: "invalid_pagination",
      source: "query_params",
    });
    const page = await loadConversationMessagePage(session.user.id, id, {
      limit: query.limit ?? 50,
      ...(query.before !== undefined ? { before: query.before } : {}),
      ...(query.cursor !== undefined ? { after: query.cursor } : {}),
    });
    if (!page) throw new ApiConflictError("conversation_history_changed");
    return Response.json(page, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/conversations/[id]/messages" });
  }
}
