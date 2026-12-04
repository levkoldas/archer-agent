import { z } from "zod";
import { appendAuditEvent } from "@robinhood-agent/db";
import { getEnv } from "@robinhood-agent/config";
import { auth } from "@/lib/auth";
import { apiError } from "@/lib/api-errors";
import { authSecurityMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { ipHash, requireRecentAuthentication } from "@/lib/session";

const bodySchema = z.object({ newEmail: z.string().trim().email().max(320) });

export const runtime = "nodejs";

/**
 * Start a verified email change/link from a recently authenticated session.
 * Wallet-only users use this first, then add a credential password after the
 * new address has been verified. The public Better Auth change-email endpoint
 * is blocked by our auth route so this recent-auth boundary cannot be skipped.
 */
export async function POST(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(authSecurityMutationLimiter, session.user.id);
    const { newEmail } = bodySchema.parse(await request.json());
    if (newEmail.toLowerCase() === session.user.email.toLowerCase() && session.user.emailVerified) {
      return Response.json(
        { requested: false, alreadyVerified: true },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    const verifyRequest = new Request(new URL("/api/auth/change-email", request.url), {
      method: "POST",
      headers,
      body: JSON.stringify({
        newEmail,
        callbackURL: `${new URL(getEnv().APP_ORIGIN).origin}/settings`,
      }),
    });
    const response = await auth.handler(verifyRequest);
    if (!response.ok) {
      const status = response.status === 429 ? 429 : 400;
      return Response.json(
        {
          error: status === 429 ? "Too many requests. Wait a moment and try again." : "Unable to use that email address.",
          code: status === 429 ? "rate_limited" : "email_change_failed",
        },
        {
          status,
          headers: {
            "cache-control": "no-store",
            ...(response.headers.get("retry-after") ? { "retry-after": response.headers.get("retry-after") as string } : {}),
          },
        },
      );
    }

    await appendAuditEvent({
      userId: session.user.id,
      actorType: "user",
      eventType: "security.email_change_requested",
      entityType: "user",
      entityId: session.user.id,
      summary: "Verified sign-in email change requested",
      metadata: { ipHash: ipHash(request) },
    });
    return Response.json({ requested: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
