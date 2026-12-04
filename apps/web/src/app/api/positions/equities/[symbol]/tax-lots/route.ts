import { z } from "zod";
import { getEquityTaxLots } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ symbol: z.string().trim().min(1).max(16) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ symbol: string }> }) {
  try {
    const session = await requireSession(request);
    const { symbol } = paramsSchema.parse(await context.params);
    const taxLots = await getEquityTaxLots(session.user.id, symbol);
    return Response.json(
      { symbol: symbol.toUpperCase(), taxLots },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
