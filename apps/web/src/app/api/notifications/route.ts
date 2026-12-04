import { z } from "zod";
import { getNotificationInbox, markAllNotificationsRead, unreadCount } from "@robinhood-agent/db";
import { ValidationFailed } from "@robinhood-agent/shared";
import { apiError, parseApiInput, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const querySchema = z.union([
  z.strictObject({ view: z.literal("count") }),
  z.strictObject({ before: z.uuid().optional() }),
]);
const patchSchema = z.strictObject({ status: z.literal("read") });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const query = parseApiInput(querySchema, Object.fromEntries(new URL(request.url).searchParams), {
      code: "validation_failed", source: "notification_view",
    });
    const result = "view" in query
      ? { unread: await unreadCount(session.user.id) }
      : await getNotificationInbox(session.user.id, query.before);
    if (!result) throw new ValidationFailed("Invalid notification cursor");
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await requireSession(request);
    await parseJsonRequest(request, patchSchema, { maxBytes: 256, source: "notification_status" });
    await markAllNotificationsRead(session.user.id);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
