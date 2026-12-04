import { db, schema, type Transaction } from "@robinhood-agent/db";
import { and, eq, gt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { auth } from "./auth";

export class HttpAuthError extends Error {
  readonly code: "authentication_required" | "forbidden" | "two_factor_required";

  constructor(
    readonly status: 401 | 403,
    message: string,
    code?: "authentication_required" | "forbidden" | "two_factor_required",
  ) {
    super(message);
    this.code = code ?? (status === 401 ? "authentication_required" : "forbidden");
  }
}

/** §13.4: step-up/second-factor marker stored in the authenticated server session. */
function stepUpVerifiedAt(session: { session: Record<string, unknown> }): Date | null {
  const value = session.session["stepUpVerifiedAt"];
  if (!(value instanceof Date) && typeof value !== "string") return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function recordSessionStepUp(
  { user, session }: { user: { id: string }; session: { id: string } },
  client: Pick<Transaction, "update"> = db,
): Promise<Date> {
  const [updated] = await client.update(schema.session)
    .set({ stepUpVerifiedAt: sql`statement_timestamp()` })
    .where(and(
      eq(schema.session.id, session.id),
      eq(schema.session.userId, user.id),
      gt(schema.session.expiresAt, sql`statement_timestamp()`),
    ))
    .returning({ verifiedAt: schema.session.stepUpVerifiedAt });
  if (!updated?.verifiedAt) throw new HttpAuthError(401, "The session is no longer active");
  return updated.verifiedAt;
}

/**
 * Better Auth 1.7 intentionally does not challenge passwordless sign-in paths
 * with its 2FA plugin. A two-factor-enabled user therefore has an application
 * session only after this per-session marker is present.
 */
export function sessionNeedsSecondFactor(session: {
  user: { twoFactorEnabled?: boolean | null | undefined };
  session: Record<string, unknown>;
}): boolean {
  return Boolean(session.user.twoFactorEnabled) && !stepUpVerifiedAt(session);
}

export async function getAuthoritativeSession(request: Request) {
  return auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
}

export async function requireSession(request: Request, options?: { allowPendingSecondFactor?: boolean }) {
  const session = await getAuthoritativeSession(request);
  if (!session) throw new HttpAuthError(401, "Authentication required");
  if (!options?.allowPendingSecondFactor && sessionNeedsSecondFactor(session)) {
    throw new HttpAuthError(403, "Two-factor verification is required", "two_factor_required");
  }
  return session;
}

/** Recent authentication window (§13.4). */
function isFreshSession(session: { session: { createdAt: Date | string } }, windowSeconds = 300): boolean {
  const created = new Date(session.session.createdAt).getTime();
  return Date.now() - created <= windowSeconds * 1000;
}

export async function requireFreshSession(request: Request) {
  const session = await requireSession(request);
  if (!isFreshSession(session)) throw new HttpAuthError(403, "Recent authentication is required");
  return session;
}

export function requireStepUpWithin(session: { session: Record<string, unknown> }, windowSeconds = 300): void {
  const verifiedAt = stepUpVerifiedAt(session);
  if (!verifiedAt || Date.now() - verifiedAt.getTime() > windowSeconds * 1000) {
    throw new HttpAuthError(403, "Recent step-up authentication is required for this action");
  }
}

/**
 * Sensitive account-authentication changes require either a freshly-created
 * completed session or a recent explicit 2FA step-up marker. This avoids
 * allowing a long-lived stolen session to attach a new durable sign-in method.
 */
export async function requireRecentAuthentication(request: Request) {
  const session = await requireSession(request);
  if (isFreshSession(session)) return session;
  const verifiedAt = stepUpVerifiedAt(session);
  if (verifiedAt && Date.now() - verifiedAt.getTime() <= 300_000) return session;
  throw new HttpAuthError(403, "Recent authentication is required");
}

export function ipHash(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() ?? "unknown";
  return createHash("sha256").update(`ip:${ip}`).digest("hex").slice(0, 20);
}
