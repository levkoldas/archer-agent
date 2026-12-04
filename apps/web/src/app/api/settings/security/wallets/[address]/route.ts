import { apiError } from "@/lib/api-errors";
import { authSecurityMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { ipHash, requireRecentAuthentication } from "@/lib/session";
import { setPrimaryWallet, unlinkWallet } from "@/lib/wallet-security";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ address: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(authSecurityMutationLimiter, session.user.id);
    const { address } = await context.params;
    const wallets = await setPrimaryWallet(session.user.id, decodeURIComponent(address));
    return Response.json({ updated: true, wallets }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(authSecurityMutationLimiter, session.user.id);
    const { address } = await context.params;
    const wallets = await unlinkWallet({
      userId: session.user.id,
      currentSessionId: session.session.id,
      address: decodeURIComponent(address),
      ipHash: ipHash(request),
    });
    return Response.json({ unlinked: true, wallets }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
