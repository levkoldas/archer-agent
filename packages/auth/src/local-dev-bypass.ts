import "server-only";

import { hashPassword } from "better-auth/crypto";
import { getEnv } from "@robinhood-agent/config";
import { authSchema, withTransaction } from "@robinhood-agent/db";
import { and, eq } from "drizzle-orm";

const LOCAL_DEV_EMAIL = "dev@local.test";
const LOCAL_DEV_PASSWORD = "local-dev-only-password";

export function isLocalDevAuthBypassEnabled(): boolean {
  const env = getEnv();
  return env.NODE_ENV === "development" && env.LOCAL_DEV_AUTH_BYPASS;
}

async function ensureLocalDevUser(): Promise<void> {
  await withTransaction(async (tx) => {
    const [user] = await tx
      .insert(authSchema.user)
      .values({ name: "Local Dev", email: LOCAL_DEV_EMAIL, emailVerified: true })
      .onConflictDoUpdate({
        target: authSchema.user.email,
        set: { emailVerified: true, updatedAt: new Date() },
      })
      .returning({ id: authSchema.user.id });
    if (!user) throw new Error("Failed to create local dev user");
    const [credential] = await tx
      .select({ id: authSchema.account.id })
      .from(authSchema.account)
      .where(and(eq(authSchema.account.providerId, "credential"), eq(authSchema.account.accountId, user.id)));
    if (credential) return;
    await tx.insert(authSchema.account).values({
      userId: user.id,
      accountId: user.id,
      providerId: "credential",
      password: await hashPassword(LOCAL_DEV_PASSWORD),
    });
  });
}

/** Create a real Better Auth session for the fixed local dev user. */
export async function signInLocalDevUser(request: Request): Promise<Response> {
  if (!isLocalDevAuthBypassEnabled()) {
    return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }

  await ensureLocalDevUser();
  const { auth } = await import("./server.js");
  return auth.api.signInEmail({
    body: {
      email: LOCAL_DEV_EMAIL,
      password: LOCAL_DEV_PASSWORD,
      rememberMe: true,
    },
    headers: request.headers,
    asResponse: true,
  });
}
