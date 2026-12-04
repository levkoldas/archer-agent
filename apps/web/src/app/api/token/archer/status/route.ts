import { apiError } from "@/lib/api-errors";
import { resolveArcherStatusCached } from "@/lib/archer-status";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/token/archer/status — linked-wallet $ARCHER balance and membership tier. */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const bypass = new URL(request.url).searchParams.get("refresh") === "1";
    const status = await resolveArcherStatusCached(session.user.id, bypass);
    return Response.json(status, { headers: { "cache-control": "private, max-age=30" } });
  } catch (error) {
    return apiError(error);
  }
}
