import { getEnv } from "@robinhood-agent/config";
import { isLocalDevAuthBypassEnabled, signInLocalDevUser } from "@robinhood-agent/auth/server";
import { sanitizePageReturnTo } from "@/lib/page-session";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!isLocalDevAuthBypassEnabled()) {
    return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }

  const next = sanitizePageReturnTo(new URL(request.url).searchParams.get("next") ?? undefined);
  const signIn = await signInLocalDevUser(request);
  if (!signIn.ok) {
    return Response.json({ error: "dev_sign_in_failed" }, { status: 500, headers: { "cache-control": "no-store" } });
  }

  const headers = new Headers(signIn.headers);
  headers.set("Location", new URL(next, getEnv().APP_ORIGIN).toString());
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers });
}
