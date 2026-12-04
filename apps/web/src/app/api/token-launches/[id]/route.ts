import { getTokenLaunchStatus } from "@robinhood-agent/chain-service";
import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const paramsSchema = z.object({ id: z.string().uuid() });

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    return Response.json(await getTokenLaunchStatus(session.user.id, id), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/[id]" });
  }
}

