import { z } from "zod";
import { removePasskey } from "@/lib/account-security";
import { apiError, parseApiInput } from "@/lib/api-errors";
import { authSecurityMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { ipHash, requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const route = "/api/settings/security/passkeys/:id";
  try {
    const { user, session } = await requireSession(request);
    const { id } = parseApiInput(paramsSchema, await context.params, { code: "validation_failed", source: "passkey_id" });
    await consumeOrThrow(authSecurityMutationLimiter, user.id);
    await removePasskey({ userId: user.id, id, currentSessionId: session.id, ipHash: ipHash(request) });
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route });
  }
}
