import { setTokenLaunchWatchlist } from "@robinhood-agent/chain-service";
import { z } from "zod";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const paramsSchema = z.object({ id: z.string().uuid() });
const bodySchema = z.object({ isWatchlisted: z.boolean() }).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = await parseJsonRequest(request, bodySchema, { maxBytes: 256, source: "token_launch_watchlist" });
    return Response.json(await setTokenLaunchWatchlist(session.user.id, id, input.isWatchlisted), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/[id]/watchlist" });
  }
}

