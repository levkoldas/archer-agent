import { z } from "zod";
import { recordExternalWalletSubmission } from "@robinhood-agent/chain-service";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
const bodySchema = z.object({ txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict();
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/actions/:id/submitted — the browser reports the broadcast
 * transaction hash after wallet signing. The server validates the onchain
 * transaction (from/to/data/value) against the approved intent before
 * accepting it. If the network has not indexed the returned hash yet, the
 * intent moves to reconciliation and cannot be resubmitted (§38).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = await parseJsonRequest(request, bodySchema, {
      maxBytes: 512,
      source: "chain_action_submission",
    });
    const network = robinhoodChainNetwork();
    const result = await recordExternalWalletSubmission(session.user.id, id, network, input.txHash as `0x${string}`);
    return Response.json(
      {
        submitted: true,
        status: result.status,
        txHash: input.txHash,
        note:
          result.status === "reconciliation_required"
            ? "The wallet returned a hash, but the network has not indexed it yet. Status reconciliation is in progress; do not resubmit."
            : "Submitted; confirmation and finality are tracked in stages.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
