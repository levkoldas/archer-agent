import { quoteTokenLaunchBuy } from "@robinhood-agent/chain-service";
import { z } from "zod";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const paramsSchema = z.object({ id: z.string().uuid() });
const bodySchema = z.object({ exactAmountInWei: z.string().regex(/^[1-9]\d{0,77}$/) }).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = await parseJsonRequest(request, bodySchema, { maxBytes: 512, source: "token_launch_quote" });
    return Response.json(await quoteTokenLaunchBuy(session.user.id, id, input.exactAmountInWei), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/[id]/quote" });
  }
}

