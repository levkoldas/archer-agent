import { listCorporateActions, listPendingCorporateActions } from "@robinhood-agent/robinhood-chain";
import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/stock-tokens/corporate-actions (§17.5). */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const url = new URL(request.url);
    const pendingOnly = url.searchParams.get("pending") === "1";
    const listActions = pendingOnly ? listPendingCorporateActions : listCorporateActions;
    const actions = await listActions(undefined, undefined, STOCK_TOKEN_CHAIN_ID);
    return Response.json({ corporateActions: actions }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
