import "server-only";

import { randomBytes } from "node:crypto";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { verifyJWT } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { siwe, twoFactor } from "better-auth/plugins";
import { getEnv } from "@robinhood-agent/config";
import { authSchema, db } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { enqueueTransactionalEmail } from "./email.js";
import { createAuthRateLimitStorage } from "./rate-limit-storage.js";
import { verifyEthereumMessage } from "./ethereum.js";
import { isSupportedWalletChain } from "./wallet.js";

const env = getEnv();
const origin = new URL(env.APP_ORIGIN).origin;
const log = createLogger({ component: "better-auth" });
const passwordResetLifetimeSeconds = 1800;
const emailVerificationLifetimeSeconds = 3600;

/**
 * Better Auth server configuration (§13.1):
 * - email/password with mandatory verification and SMTP reset;
 * - passkeys and TOTP two-factor with backup codes;
 * - PostgreSQL sessions and one-time verification state; Valkey rate limits;
 * - trusted origins restricted to APP_ORIGIN;
 * - secure cookies in production; PostgreSQL remains the session authority.
 */
export const auth = betterAuth({
  appName: env.APP_NAME,
  baseURL: origin,
  secret: env.BETTER_AUTH_SECRET_CURRENT,
  trustedOrigins: [origin],
  // Settings owns these operations; only the application may invoke the
  // underlying server APIs. Disable their HTTP routes in Better Auth's router.
  disabledPaths: [
    "/change-email",
    "/set-password",
    "/unlink-account",
    "/passkey/list-user-passkeys",
    "/passkey/delete-passkey",
  ],
  database: drizzleAdapter(db, { provider: "pg", schema: authSchema, transaction: true }),
  verification: { storeIdentifier: "hashed" },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    revokeSessionsOnPasswordReset: true,
    resetPasswordTokenExpiresIn: passwordResetLifetimeSeconds,
    sendResetPassword: async ({ user, url, token }) => {
      const expiresAt = await passwordResetExpiry(token);
      if (!expiresAt) return;
      await enqueueTransactionalEmail({
        to: user.email,
        subject: `${env.APP_NAME} password reset`,
        text: `Reset your password using this link:\n\n${url}\n\nIf you did not request this, no action is required.`,
        expiresAt,
      });
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    expiresIn: emailVerificationLifetimeSeconds,
    sendVerificationEmail: async ({ user, url, token }) => {
      const claims = await verifyJWT<{ exp?: number }>(token, env.BETTER_AUTH_SECRET_CURRENT);
      if (typeof claims?.exp !== "number") return;
      await enqueueTransactionalEmail({
        to: user.email,
        subject: `Verify your ${env.APP_NAME} email`,
        text: `Verify your email address using this link:\n\n${url}`,
        expiresAt: new Date(claims.exp * 1_000),
      });
    },
  },
  user: {
    deleteUser: { enabled: true },
    changeEmail: { enabled: true },
  },
  session: {
    expiresIn: 604_800,
    updateAge: 86_400,
    freshAge: 300,
    additionalFields: {
      stepUpVerifiedAt: { type: "date", required: false, defaultValue: undefined, input: false },
    },
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session, context) => {
          const [security] = await db
            .select({ twoFactorEnabled: authSchema.user.twoFactorEnabled })
            .from(authSchema.user)
            .where(eq(authSchema.user.id, session.userId))
            .limit(1);
          if (!security?.twoFactorEnabled) return { data: session };

          // Better Auth intentionally limits automatic 2FA challenges to
          // credential sign-ins. Passwordless methods such as passkeys and
          // SIWE therefore create a session before the second factor. The web
          // application treats a missing marker as an MFA-pending session and
          // gates every product/auth mutation until verification succeeds.
          // Sessions created by Better Auth after its own credential 2FA flow
          // are born verified so users are not challenged twice.
          const path = context?.path ?? "";
          const verifiedByTwoFactor =
            path === "/two-factor/verify-totp" ||
            path === "/two-factor/verify-backup-code" ||
            path === "/two-factor/verify-otp";
          return {
            data: {
              ...session,
              stepUpVerifiedAt: verifiedByTwoFactor ? new Date() : null,
            },
          };
        },
      },
    },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
    customStorage: createAuthRateLimitStorage(),
  },
  advanced: {
    useSecureCookies: env.NODE_ENV === "production",
    cookiePrefix: "robinhood-agent",
    database: { generateId: false, defaultFindManyLimit: 100 },
    ipAddress: {
      ipAddressHeaders: ["x-forwarded-for", "x-real-ip"],
      trustedProxies: ["127.0.0.1", "::1"],
    },
  },
  onAPIError: {
    onError: (error, ctx) => {
      // Record the raw Better Auth error code/status server-side (e.g.
      // PASSWORD_TOO_SHORT, INVALID_EMAIL, FAILED_TO_CREATE_USER) so
      // operators can diagnose auth failures. The customer UI maps these
      // codes to sanitized messages; raw codes/messages are never shown to
      // the user verbatim. Credentials are never part of the error body.
      const body = (error as { body?: { code?: string; message?: string } } | null | undefined)?.body;
      log.warn(
        {
          err: error instanceof Error ? error.message : undefined,
          authPath: (ctx as { path?: string } | null | undefined)?.path,
          status: (error as { statusCode?: number } | null | undefined)?.statusCode,
          code: body?.code,
          message: body?.message,
        },
        "better-auth api error",
      );
    },
  },
  plugins: [
    passkey({
      rpID: new URL(env.APP_ORIGIN).hostname,
      rpName: env.APP_NAME,
      origin,
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    }),
    siwe({
      domain: new URL(env.APP_ORIGIN).host,
      emailDomainName: new URL(env.APP_ORIGIN).hostname,
      anonymous: true,
      getNonce: () => Promise.resolve(randomBytes(18).toString("hex")),
      verifyMessage: async ({ message, signature, address, chainId }) => {
        const numericChainId = Number(chainId);
        if (!isSupportedWalletChain(numericChainId)) return false;
        return verifyEthereumMessage({ message, signature, address, chainId: numericChainId });
      },
    }),
    twoFactor({ issuer: env.APP_NAME, allowPasswordless: true }),
  ],
});

async function passwordResetExpiry(token: string): Promise<Date | undefined> {
  const { internalAdapter } = await auth.$context;
  const verification = await internalAdapter.findVerificationValue(`reset-password:${token}`).catch(() => {
    // Adapter errors can contain the verification identifier or bind values.
    throw new Error("Could not read password reset expiration");
  });
  return verification?.expiresAt;
}

export { verifyEthereumMessage, toChecksumEthereumAddress } from "./ethereum.js";
export type Auth = typeof auth;
export { isLocalDevAuthBypassEnabled, signInLocalDevUser } from "./local-dev-bypass.js";
