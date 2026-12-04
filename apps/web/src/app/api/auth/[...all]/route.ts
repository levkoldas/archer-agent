import { toNextJsHandler } from "better-auth/next-js";
import { apiError } from "@/lib/api-errors";
import { auth } from "@/lib/auth";
import { authAttemptLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { getAuthoritativeSession, ipHash, recordSessionStepUp, sessionNeedsSecondFactor } from "@/lib/session";

export const runtime = "nodejs";

const nextHandler = toNextJsHandler(auth);
const secondFactorVerificationPaths = new Set([
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/verify-otp",
]);
const pendingSecondFactorAllowedPaths = new Set([
  "/get-session",
  "/sign-out",
  ...secondFactorVerificationPaths,
]);
const walletAuthenticationPaths = new Set(["/siwe/nonce", "/siwe/verify"]);

function authPath(request: Request): string {
  const pathname = new URL(request.url).pathname;
  return pathname.startsWith("/api/auth") ? pathname.slice("/api/auth".length) || "/" : pathname;
}

async function handle(request: Request, method: "GET" | "POST"): Promise<Response> {
  const path = authPath(request);
  // The application pre-check is only needed where the application logic below
  // consumes the session (the pending-2FA gate and the step-up stamp). For
  // paths in the allowed set that are not 2FA verifications — most notably
  // /get-session and /sign-out, which the client calls on every mount — the
  // authoritative fetch is skipped and Better Auth performs its own single
  // internal lookup, avoiding a redundant DB round trip per request.
  const needsSessionPrecheck =
    !pendingSecondFactorAllowedPaths.has(path) || secondFactorVerificationPaths.has(path);
  const currentSession = needsSessionPrecheck ? await getAuthoritativeSession(request) : null;
  const pendingSecondFactor = Boolean(currentSession && sessionNeedsSecondFactor(currentSession));

  if (walletAuthenticationPaths.has(path)) {
    try {
      await consumeOrThrow(authAttemptLimiter, `wallet:${ipHash(request)}`);
    } catch (error) {
      return apiError(error, { route: "/api/auth/:path" });
    }
  }

  // A passwordless Better Auth sign-in can create a normal session before its
  // optional TOTP factor is proven. Treat that session as a narrow challenge
  // session at the auth boundary too, so it cannot call delete-user, passkey
  // enrollment, password/account mutations, or other built-in auth endpoints.
  if (pendingSecondFactor && !pendingSecondFactorAllowedPaths.has(path)) {
    return Response.json(
      { error: "Complete two-factor verification to continue.", code: "two_factor_required" },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  const response = await nextHandler[method](request);

  // Credential 2FA creates a fresh session inside Better Auth and is stamped
  // by the database hook. Passwordless 2FA verifies against an already-created
  // session, so stamp that existing row only after Better Auth accepts the
  // factor. Direct calls and the application step-up route therefore share the
  // same server-side authority marker.
  if (currentSession?.user.twoFactorEnabled && secondFactorVerificationPaths.has(path) && response.ok) {
    try {
      await recordSessionStepUp(currentSession);
    } catch (error) {
      return apiError(error);
    }
  }

  return response;
}

export function GET(request: Request) {
  return handle(request, "GET");
}

export function POST(request: Request) {
  return handle(request, "POST");
}
