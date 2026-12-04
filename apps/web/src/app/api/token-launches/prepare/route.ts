import { prepareTokenLaunch } from "@robinhood-agent/chain-service";
import { tokenLaunchFormSchema } from "@robinhood-agent/robinhood-chain";
import { z } from "zod";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = tokenLaunchFormSchema.omit({ clientRequestId: true }).strict();
const idempotencySchema = z.string().uuid();

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const clientRequestId = idempotencySchema.parse(request.headers.get("idempotency-key"));
    const input = await parseJsonRequest(request, bodySchema, {
      maxBytes: 65_536,
      source: "token_launch_prepare",
    });
    const result = await prepareTokenLaunch(session.user.id, {
      ...input,
      clientRequestId,
      source: "direct_ui",
    });
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/prepare" });
  }
}
