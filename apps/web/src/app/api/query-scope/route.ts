import { requireSession } from "@/lib/session";
import { getUserQueryScope } from "@/lib/page-query-scope";
import { apiError } from "@/lib/api-errors";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    return Response.json(await getUserQueryScope(session.user.id), { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return apiError(error); }
}
