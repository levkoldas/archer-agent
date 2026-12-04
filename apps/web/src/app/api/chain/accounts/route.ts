import { desc, eq } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/accounts — the user's chain execution accounts (§15.1). */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const accounts = await db
      .select()
      .from(schema.chainExecutionAccount)
      .where(eq(schema.chainExecutionAccount.userId, session.user.id))
      .orderBy(desc(schema.chainExecutionAccount.createdAt));
    return Response.json({ accounts }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
