import { z } from "zod";
import { getRunReceipt } from "@robinhood-agent/db";
import { apiError, parseApiInput } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const paramsSchema = z.object({ runId: z.guid() });

export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    const session = await requireSession(request);
    const { runId } = parseApiInput(paramsSchema, await context.params, {
      code: "validation_failed",
      source: "route_params",
    });
    const receipt = await getRunReceipt(session.user.id, runId);
    if (!receipt) {
      return Response.json({ error: "run_not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
    }
    return Response.json(receipt, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/agent/runs/[runId]/receipt" });
  }
}
