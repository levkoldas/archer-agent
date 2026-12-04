import { getEnv } from "@robinhood-agent/config";
import { finishMcpOAuth } from "@robinhood-agent/mcp";
import { createLogger } from "@robinhood-agent/logging";
import { z } from "zod";
import { connectCallbackLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const log = createLogger({ component: "mcp-oauth-callback" });
const callbackSchema = z.object({
  code: z.string().min(1).max(8_192),
  state: z.string().min(32).max(512),
  iss: z.url().max(2_048).optional(),
});

function callbackRedirect(path: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL(path, getEnv().APP_ORIGIN).href,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(connectCallbackLimiter, `mcp-callback:${session.user.id}`);
    const url = new URL(request.url);
    const parsed = callbackSchema.safeParse({
      code: url.searchParams.get("code"),
      state: url.searchParams.get("state"),
      iss: url.searchParams.get("iss") ?? undefined,
    });
    if (!parsed.success) {
      return callbackRedirect("/connections?result=error&code=mcp_oauth_failed");
    }
    const { iss, ...callback } = parsed.data;
    const result = await finishMcpOAuth({
      userId: session.user.id,
      ...callback,
      ...(iss ? { issuer: iss } : {}),
    });
    return callbackRedirect(`/connections?connection=${encodeURIComponent(result.connectionId)}&result=connected`);
  } catch (error) {
    log.warn({ err: error }, "MCP OAuth callback failed");
    // Distinguish authentication failures from post-auth connection
    // verification failures so the browser never reports "authorization
    // failed" for a server that is merely unavailable.
    const { McpError } = await import("@robinhood-agent/mcp");
    const code =
      error instanceof McpError && (error.code === "mcp_auth_required" || error.code === "mcp_oauth_failed")
        ? `result=auth_error&code=${encodeURIComponent(error.code)}`
        : `result=connection_error&code=${
            error instanceof McpError ? encodeURIComponent(error.code) : "mcp_server_unavailable"
          }`;
    return callbackRedirect(`/connections?${code}`);
  }
}
