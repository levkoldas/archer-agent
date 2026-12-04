import { z } from "zod";
import { createCancelIntent } from "@robinhood-agent/trade-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.string().min(1) });
const bodySchema = z.object({
  assetClass: z.enum(["equity", "option", "crypto"]),
  symbol: z.string().trim().min(1).max(64),
});
export const runtime = "nodejs";

/**
 * Cancellation intent (§11.7, §26): binds to an exact Robinhood order ID and
 * requires approval by default. The trade service owns the authoritative
 * cancelability revalidation (exact order lookup, cancelable-state check,
 * observed-order capture, real account-number resolution); this route only
 * authenticates, parses, calls the service, and maps domain errors.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = bodySchema.parse(await request.json());
    const intent = await createCancelIntent(
      session.user.id,
      { orderId: id, assetClass: input.assetClass, symbol: input.symbol },
      "direct_ui",
    );
    return Response.json(
      {
        cancelIntentId: intent.id,
        status: intent.status,
        expiresAt: intent.previewExpiresAt,
        message: "Cancellation requires explicit approval before Robinhood is contacted.",
      },
      { status: 201, headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
