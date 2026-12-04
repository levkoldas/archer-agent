import { listPasskeys } from "@/lib/account-security";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { user } = await requireSession(request);
    return Response.json({ passkeys: await listPasskeys(user.id) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/settings/security/passkeys" });
  }
}
