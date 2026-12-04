import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { authSecurityMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { ipHash, requireRecentAuthentication } from "@/lib/session";
import { verifyAndLinkWallet } from "@/lib/wallet-security";

const bodySchema = z.object({
  challengeId: z.string().uuid(),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/).max(8194),
});

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(authSecurityMutationLimiter, session.user.id);
    const input = bodySchema.parse(await request.json());
    const wallets = await verifyAndLinkWallet({
      userId: session.user.id,
      challengeId: input.challengeId,
      signature: input.signature,
      ipHash: ipHash(request),
    });
    return Response.json({ linked: true, wallets }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
