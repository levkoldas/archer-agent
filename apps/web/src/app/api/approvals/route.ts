import { listReviewableTradeIntents } from "@robinhood-agent/trade-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";
import { toApprovalDetails } from "@/lib/trade-approvals";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const rows = await listReviewableTradeIntents(session.user.id);
    return Response.json(
      { approvals: rows.map(toApprovalDetails) },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error, { route: "/api/approvals" });
  }
}
