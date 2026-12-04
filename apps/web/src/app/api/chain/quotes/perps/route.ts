import { z } from "zod";
import { lighterAdapter } from "@robinhood-agent/robinhood-chain";
import { arcusAdapter } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const perpsQuoteSchema = z.object({
  provider: z.enum(["lighter", "arcus"]),
  marketId: z.string().min(1),
  side: z.enum(["long", "short"]),
  size: z.string().min(1),
  orderType: z.enum(["market", "limit"]).default("market"),
  price: z.string().optional(),
  leverage: z.number().int().min(1).max(100).optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/quotes/perps — perps quotes (operation-specific capability
 * gating, §28–§30). The exact capability being invoked (`orders`) must be
 * live; a generally "enabled" integration whose order method is unavailable
 * (e.g. Arcus) never produces an order quote.
 */
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = perpsQuoteSchema.parse(await request.json());
    const adapter = input.provider === "lighter" ? lighterAdapter : arcusAdapter;
    const capabilities = await adapter.capabilities();
    if (!capabilities.enabled || capabilities.orders !== true) {
      return Response.json(
        {
          quote: null,
          capabilities,
          message:
            capabilities.orders === true
              ? `${input.provider} direct integration is not enabled; see capabilities`
              : `${input.provider} reports order quoting as unsupported by the implementation; order quotes are unavailable.`,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const quote = await adapter.quoteOrder({
      marketId: input.marketId,
      side: input.side,
      size: input.size,
      orderType: input.orderType,
      ...(input.price ? { price: input.price } : {}),
      ...(input.leverage ? { leverage: input.leverage } : {}),
    });
    return Response.json({ quote, capabilities }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
