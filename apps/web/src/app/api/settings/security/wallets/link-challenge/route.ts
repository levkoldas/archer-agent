import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { authSecurityMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireRecentAuthentication } from "@/lib/session";
import { cleanupWalletLinkChallenges, createWalletLinkChallenge } from "@/lib/wallet-security";

const bodySchema = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  chainId: z.number().int().positive(),
});

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(authSecurityMutationLimiter, session.user.id);
    const input = bodySchema.parse(await request.json());
    await cleanupWalletLinkChallenges(session.user.id);
    const challenge = await createWalletLinkChallenge({ userId: session.user.id, ...input });
    return Response.json(challenge, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
