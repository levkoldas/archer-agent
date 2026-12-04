import { getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { finishRobinhoodOAuth } from "@robinhood-agent/robinhood";
import { z } from "zod";
import { connectCallbackLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const log = createLogger({ component: "robinhood-oauth-callback" });
const callbackSchema = z.object({
  code: z.string().min(1).max(8_192),
  state: z.string().min(32).max(512),
  iss: z.url().max(2_048),
});

function callbackRedirect(search: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL(`/connections?${search}`, getEnv().APP_ORIGIN).href,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

/**
 * OAuth callback (§10.2): state/PKCE correlation values live in Valkey.
 *
 * Result semantics distinguish three outcomes:
 *   connected          — OAuth + MCP verification + tool discovery succeeded
 *   connection_error   — credentials were stored but MCP verification/discovery
 *                        failed (the durable backend diagnostic is refetched by
 *                        the browser from the connection detail)
 *   auth_error         — the authorization exchange itself failed
 *   refresh_required   — credentials were stored but the server rejected them
 *
 * Only safe, non-secret codes are ever placed in query parameters; raw
 * provider responses, tokens, and exception messages never leave the backend.
 */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(connectCallbackLimiter, `robinhood-callback:${session.user.id}`);
    const url = new URL(request.url);
    const parsed = callbackSchema.safeParse({
      code: url.searchParams.get("code"),
      state: url.searchParams.get("state"),
      iss: url.searchParams.get("iss"),
    });
    if (!parsed.success) {
      return callbackRedirect("result=auth_error&code=mcp_auth_required");
    }
    const outcome = await finishRobinhoodOAuth(session.user.id, parsed.data);
    if (outcome.result === "connected") {
      return callbackRedirect("result=connected&source=robinhood");
    }
    if (outcome.result === "refresh_required") {
      return callbackRedirect(`result=refresh_required&code=${encodeURIComponent(outcome.code)}`);
    }
    return callbackRedirect(
      `result=connection_error&code=${encodeURIComponent(outcome.code)}${
        outcome.phase ? `&phase=${encodeURIComponent(outcome.phase)}` : ""
      }${outcome.httpStatus !== null ? `&http=${outcome.httpStatus}` : ""}`,
    );
  } catch (error) {
    log.warn({ err: error }, "Robinhood OAuth callback failed");
    return callbackRedirect("result=auth_error&code=mcp_auth_required");
  }
}
