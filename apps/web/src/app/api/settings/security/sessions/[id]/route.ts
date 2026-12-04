import { and, eq } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { user, session } = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    if (id === session.id) {
      return Response.json({ error: "Sign out instead of revoking your current session.", code: "current_session" }, { status: 409 });
    }
    const [deleted] = await db.delete(schema.session)
      .where(and(eq(schema.session.userId, user.id), eq(schema.session.id, id)))
      .returning({ id: schema.session.id });
    if (!deleted) return Response.json({ error: "Session not found.", code: "not_found" }, { status: 404 });
    return Response.json({ revoked: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
