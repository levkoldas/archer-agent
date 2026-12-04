import { z } from "zod";
import { runScan } from "@robinhood-agent/robinhood";
import { apiError, parseApiInput, parseJsonRequest } from "@/lib/api-errors";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.string().trim().min(1).max(128) });
export const runtime = "nodejs";

/** Run a saved scanner deterministically (§10.6). */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    await consumeOrThrow(marketDataLimiter, `scan-run:${session.user.id}`);
    const { id } = parseApiInput(paramsSchema, await context.params, { code: "validation_failed", source: "scan_id" });
    if (request.body) {
      await parseJsonRequest(request, z.strictObject({}), {
        maxBytes: 1_024, source: "scan_run",
      });
    }
    const result = await runScan(session.user.id, id);
    return Response.json({ result }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/scans/:id/run" });
  }
}
