import { validateModelRegistry } from "@robinhood-agent/agent";
import { loadProviderFile } from "@robinhood-agent/config";
import { checkDatabase } from "@robinhood-agent/db";
import { checkValkey } from "@robinhood-agent/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Machine-readable readiness probe. Customer-facing diagnostics are intentionally not exposed. */
export async function GET() {
  try {
    validateModelRegistry(loadProviderFile());
    await Promise.all([checkDatabase(), checkValkey()]);
    return Response.json({ status: "ready" }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ status: "not_ready" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
