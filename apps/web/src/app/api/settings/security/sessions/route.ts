import { and, desc, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** List active sessions without returning their bearer tokens. */
export async function GET(request: Request) {
  try {
    const { user, session } = await requireSession(request);
    const sessions = await db.select({
      id: schema.session.id,
      userAgent: schema.session.userAgent,
      ipAddress: schema.session.ipAddress,
      createdAt: schema.session.createdAt,
      expiresAt: schema.session.expiresAt,
      current: sql<boolean>`${schema.session.id} = ${session.id}`,
    }).from(schema.session)
      .where(and(eq(schema.session.userId, user.id), gt(schema.session.expiresAt, sql`now()`)))
      .orderBy(desc(schema.session.createdAt), desc(schema.session.id));
    return Response.json({ sessions }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
