import { z } from "zod";
import { recordTypedDataRelay } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
const bodySchema = z.object({
  signature: z.string().regex(/^0x[0-9a-fA-F]{2,}$/),
  provider: z.enum(["uniswapx"]),
  quoteId: z.string().optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/actions/:id/relay — typed-intent relay (§11). UniswapX
 * orders are EIP-712 intents, NOT EVM transactions.
 * The browser signs the exact provider-returned typed data and the server:
 *  1. verifies the signature recovers to the intent's execution account over
 *     the immutable stored payload;
 *  2. matches the reported quote id against the approved quote;
 *  3. relays to the provider API and persists the provider order id;
 *  4. enqueues provider-specific reconciliation.
 * `/submitted` is retained exclusively for an EVM transaction hash.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = bodySchema.parse(await request.json());
    const result = await recordTypedDataRelay(session.user.id, id, {
      signature: input.signature as `0x${string}`,
      provider: input.provider,
      ...(input.quoteId ? { quoteId: input.quoteId } : {}),
    });
    return Response.json(
      {
        relayed: true,
        intentId: result.intentId,
        provider: result.provider,
        externalOrderId: result.externalOrderId,
        note: "Provider order relayed; fill state is reconciled in stages.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
