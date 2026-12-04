import "server-only";

import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isLocalDevAuthBypassEnabled } from "@robinhood-agent/auth/server";
import { auth } from "./auth";
import { sessionNeedsSecondFactor } from "./session";

const fallbackReturnTo = "/agent";
const returnOrigin = "https://robinhood-agent.invalid";
const productRoutePrefixes = [
  "/agent",
  "/connections",
  "/stocks",
  "/token-analysis",
  "/prices",
  "/research",
  "/portfolio",
  "/orders",
  "/watchlists",
  "/todos",
  "/scans",
  "/automations",
  "/settings",
] as const;

/**
 * Accept only same-origin application paths for post-authentication redirects.
 * This keeps the login `next` parameter useful without turning it into an open
 * redirect surface.
 */
export function sanitizePageReturnTo(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return fallbackReturnTo;
  }

  try {
    const parsed = new URL(value, returnOrigin);
    if (parsed.origin !== returnOrigin) return fallbackReturnTo;
    const isProductRoute = productRoutePrefixes.some(
      (prefix) => parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`),
    );
    if (!isProductRoute) return fallbackReturnTo;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallbackReturnTo;
  }
}

/**
 * Read the authoritative browser session for a server-rendered page. Wrapped
 * in React `cache()` so the layout and every page in a single request share
 * one PostgreSQL lookup instead of each paying their own.
 */
export const getPageSession = cache(async () => {
  return auth.api.getSession({ headers: await headers(), query: { disableCookieCache: true } });
});

/** Require an authenticated browser session before rendering an account-bound page. */
export async function requirePageSession(returnTo = fallbackReturnTo) {
  const session = await getPageSession();
  const next = sanitizePageReturnTo(returnTo);
  if (!session?.user) {
    if (isLocalDevAuthBypassEnabled()) {
      redirect(`/api/dev/login?next=${encodeURIComponent(next)}`);
    }
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }
  if (sessionNeedsSecondFactor(session)) {
    redirect(`/two-factor?next=${encodeURIComponent(next)}`);
  }
  return session;
}
