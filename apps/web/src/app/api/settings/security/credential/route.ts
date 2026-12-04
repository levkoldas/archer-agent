import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { appendAuditEvent, db, schema } from "@robinhood-agent/db";
import { auth } from "@/lib/auth";
import { apiError } from "@/lib/api-errors";
import { authSecurityMutationLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { ipHash, requireRecentAuthentication } from "@/lib/session";

const bodySchema = z.object({ newPassword: z.string().min(12).max(128) });

export const runtime = "nodejs";

/** Add email/password as another sign-in method to an existing passwordless account. */
export async function POST(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(authSecurityMutationLimiter, session.user.id);
    const { newPassword } = bodySchema.parse(await request.json());
    if (!session.user.emailVerified) {
      return Response.json(
        { error: "Verify an email address before adding password sign-in.", code: "verified_email_required" },
        { status: 409, headers: { "cache-control": "no-store" } },
      );
    }

    const existingCredential = await db
      .select({ id: schema.account.id })
      .from(schema.account)
      .where(and(eq(schema.account.userId, session.user.id), eq(schema.account.providerId, "credential")))
      .limit(1);
    if (existingCredential[0]) {
      return Response.json(
        { error: "Email and password sign-in is already enabled.", code: "credential_already_configured" },
        { status: 409, headers: { "cache-control": "no-store" } },
      );
    }

    // Better Auth deliberately exposes setPassword as a server-only API for
    // adding a credential account to an OAuth/passwordless user. Keep it
    // behind this application's recent-auth boundary rather than exposing the
    // raw Better Auth endpoint to the browser.
    try {
      await auth.api.setPassword({
        body: { newPassword },
        headers: request.headers,
      });
    } catch {
      return Response.json(
        { error: "Unable to add password sign-in. Try again.", code: "credential_update_failed" },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }

    // Adding a durable sign-in method is a security-boundary change. Keep the
    // session that authorized it and revoke other devices so the user has one
    // authoritative post-change session.
    await db
      .delete(schema.session)
      .where(and(eq(schema.session.userId, session.user.id), ne(schema.session.id, session.session.id)));
    await appendAuditEvent({
      userId: session.user.id,
      actorType: "user",
      eventType: "security.credential_added",
      entityType: "user",
      entityId: session.user.id,
      summary: "Email and password sign-in enabled",
      metadata: { ipHash: ipHash(request) },
    });
    return Response.json({ configured: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
