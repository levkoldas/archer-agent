import { z } from "zod";
import { auth } from "@/lib/auth";
import { appendAuditEventTx, withTransaction } from "@robinhood-agent/db";
import { apiError } from "@/lib/api-errors";
import { ipHash, recordSessionStepUp, requireSession } from "@/lib/session";

const bodySchema = z.object({
  code: z.string().trim().min(6).max(16),
  method: z.enum(["totp", "backup_code"]),
});
export const runtime = "nodejs";

/**
 * §13.4 step-up verification. Verifies a TOTP code or backup code through the
 * Better Auth two-factor endpoints (via the auth handler, so the plugin's own
 * verification logic runs), then stores a short-lived step_up_verified_at
 * marker on the authenticated server session — never a browser-only flag.
 */
export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const input = bodySchema.parse(await request.json());
    if (!session.user.twoFactorEnabled) {
      return Response.json({ error: "Enable two-factor authentication before verifying a code.", code: "two_factor_not_configured" }, { status: 409 });
    }

    const verifyUrl = new URL(
      input.method === "totp" ? "/api/auth/two-factor/verify-totp" : "/api/auth/two-factor/verify-backup-code",
      request.url,
    );
    const verifyRequest = new Request(verifyUrl, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify({ code: input.code }),
    });
    const verifyResponse = await auth.handler(verifyRequest);
    if (!verifyResponse.ok) {
      const payload = (await verifyResponse.json().catch(() => ({}))) as { message?: string };
      return Response.json({ error: payload.message ?? "Invalid code", code: "invalid_code" }, { status: 400 });
    }

    const forwardedIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const stepUpVerifiedAt = await withTransaction(async (tx) => {
      const verifiedAt = await recordSessionStepUp(session, tx);
      await appendAuditEventTx(tx, {
        userId: session.user.id,
        actorType: "user",
        eventType: "security.step_up_verified",
        entityType: "session",
        entityId: session.session.id,
        summary: `Step-up authentication verified via ${input.method}`,
        metadata: { method: input.method, ipHash: ipHash(request) },
        ...(forwardedIp ? { ipAddress: forwardedIp } : {}),
      });
      return verifiedAt;
    });
    return Response.json({ verified: true, stepUpVerifiedAt }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
