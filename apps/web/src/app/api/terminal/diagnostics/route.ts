import { getTerminalProviderDiagnostics } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/terminal/diagnostics — internal provider/market diagnostics (§91).
 * Operator surface: provider limiter budgets + current state, circuit state,
 * last-429 counters, RHJ/DEX market age and chain-action reconciliation lag.
 * Never exposes high-cardinality identifiers (asset UIDs / wallets / hashes).
 */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const diagnostics = await getTerminalProviderDiagnostics();
    return Response.json(diagnostics, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
