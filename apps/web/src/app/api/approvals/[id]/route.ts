import { z } from "zod";
import { NotFound } from "@robinhood-agent/shared";
import {
  approveTradeIntent,
  executeApprovedCancel,
  executeApprovedTrade,
  getTradeIntent,
  rejectTradeIntent,
} from "@robinhood-agent/trade-service";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { approvalDecisionLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { ipHash, requireSession } from "@/lib/session";
import { toApprovalDetails } from "@/lib/trade-approvals";

const paramsSchema = z.object({ id: z.uuid() });
const decisionSchema = z.strictObject({
  decision: z.enum(["approve", "reject"]),
  previewHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const runtime = "nodejs";

/**
 * Approval detail — server-owned material fields only (§11.5, §21). The
 * response is discriminated by intent kind so the UI renders either a trade
 * approval or a cancellation approval exclusively from persisted terms, never
 * from model-generated values.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const intent = await getTradeIntent(session.user.id, id);
    if (!intent) throw new NotFound("Approval was not found");
    return Response.json(toApprovalDetails(intent), { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

/**
 * The client binds the decision to the exact version it reviewed. Order terms
 * still come exclusively from the persisted intent.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = await parseJsonRequest(request, decisionSchema, { maxBytes: 256, source: "trade_approval" });
    await consumeOrThrow(approvalDecisionLimiter, `approval:${session.user.id}`);
    if (input.decision === "reject") {
      await rejectTradeIntent(session.user.id, id, input.previewHash);
      return Response.json({ rejected: true }, { headers: { "cache-control": "no-store" } });
    }

    const approved = await approveTradeIntent(session.user.id, id, {
      previewHash: input.previewHash,
      freshSessionCreatedAt: new Date(session.session.createdAt),
      sessionId: session.session.id,
      ipHash: ipHash(request),
    });
    const isCancel = (approved.intent.previewPayload as { kind?: string } | null)?.kind === "cancel";
    if (isCancel) {
      const execution = await executeApprovedCancel(session.user.id, id, input.previewHash);
      return Response.json(
        {
          approved: true,
          submitted: execution.submitted,
          ambiguous: "ambiguous" in execution ? execution.ambiguous : false,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const execution = await executeApprovedTrade(session.user.id, id, input.previewHash);
    return Response.json(
      {
        approved: true,
        submitted: execution.submitted,
        ambiguous: "ambiguous" in execution ? execution.ambiguous : false,
        robinhoodOrderId: execution.attempt.robinhoodOrderId,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
