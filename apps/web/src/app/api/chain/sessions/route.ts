import { listChainSessions } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const sessions = await listChainSessions(session.user.id);
    return Response.json({ sessions }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

/** The provider cannot attest the exact granted policy. Never authorize an unverified grant. */
export async function POST(request: Request) {
  try {
    await requireSession(request);
    return Response.json(
      { code: "chain_session_unavailable", error: "New delegated wallet sessions are unavailable." },
      { status: 409, headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
