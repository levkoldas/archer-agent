import { getRobinhoodConnection } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const connection = await getRobinhoodConnection(session.user.id);
    return Response.json(
      connection
        ? {
            connected: connection.status === "connected",
            configured: Boolean(connection.encryptedTokenEnvelope) && connection.status !== "revoked",
            enabled: connection.enabled,
            available: connection.status === "connected" && connection.enabled,
            connectedAt: connection.connectedAt,
            lastUsedAt: connection.lastUsedAt,
          }
        : { connected: false, configured: false, enabled: false, available: false },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
