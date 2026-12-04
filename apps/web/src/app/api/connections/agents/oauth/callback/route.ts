import { apiError } from "@/lib/api-errors";
import { requireRecentAuthentication } from "@/lib/session";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    void session;
    void request;
    return Response.json({ ok: true });
  } catch (error) {
    return apiError(error, { route: "/api/connections/agents/oauth/callback" });
  }
}
