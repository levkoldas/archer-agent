import { acknowledgeTokenLaunchTerms } from "@robinhood-agent/chain-service";
import { z } from "zod";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { approvalDecisionLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bodySchema = z
  .object({
    transactionPlanId: z.string().uuid(),
    creatorFeeTermsAccepted: z.boolean().default(false),
  })
  .strict();

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(approvalDecisionLimiter, `user:${session.user.id}`);
    const input = await parseJsonRequest(request, bodySchema, {
      maxBytes: 256,
      source: "token_launch_acknowledgement",
    });
    return Response.json(await acknowledgeTokenLaunchTerms(
      session.user.id,
      input.transactionPlanId,
      input.creatorFeeTermsAccepted,
    ), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/acknowledgement" });
  }
}
