import { z } from "zod";
import { mcpConnectionService } from "@robinhood-agent/mcp";
import { startRobinhoodOAuth } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication } from "@/lib/session";

const paramsSchema = z.object({ key: z.enum(["robinhood_trading", "coingecko", "dune"]) });
const bodySchema = z
  .object({
    credential: z.unknown().optional(),
    auth: z.unknown().optional(),
    reconnect: z.boolean().optional(),
  })
  .strict()
  .refine((value) => !(value.auth && value.credential), "Use either auth or credential, not both");
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ key: string }> }) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const { key } = paramsSchema.parse(await context.params);
    const body = bodySchema.parse(await request.json().catch(() => ({})));
    if (key === "robinhood_trading") {
      return Response.json(await startRobinhoodOAuth(session.user.id, { force: body.reconnect === true }), {
        headers: { "cache-control": "no-store" },
      });
    }
    const credential = body.auth ?? body.credential;
    const result = await mcpConnectionService.connectCatalog(session.user.id, {
      catalogKey: key,
      ...(credential ? { credential } : {}),
    });
    return Response.json(result, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/catalog/[key]/connect" });
  }
}
