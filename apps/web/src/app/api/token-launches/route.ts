import { listTokenLaunches } from "@robinhood-agent/chain-service";
import { z } from "zod";
import { apiError, parseApiInput } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  wallet: z.string().optional(),
});

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const url = new URL(request.url);
    const input = parseApiInput(
      querySchema,
      { cursor: url.searchParams.get("cursor") ?? undefined, limit: url.searchParams.get("limit") ?? undefined, wallet: url.searchParams.get("wallet") ?? undefined },
      { code: "invalid_pagination", source: "token_launch_list_query" },
    );
    const result = await listTokenLaunches(session.user.id, input);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches" });
  }
}

