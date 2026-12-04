import { prepareTokenLaunchComposer } from "@robinhood-agent/chain-service";
import { tokenLaunchComposerInputSchema } from "@robinhood-agent/robinhood-chain";
import { z } from "zod";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = tokenLaunchComposerInputSchema.omit({ clientRequestId: true }).strict();

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const clientRequestId = z.string().uuid().parse(request.headers.get("idempotency-key"));
    const input = await parseJsonRequest(request, bodySchema, {
      maxBytes: 131_072,
      source: "token_launch_protocol_composer",
    });
    return Response.json(await prepareTokenLaunchComposer(session.user.id, {
      ...input,
      clientRequestId,
    }), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/composer" });
  }
}
