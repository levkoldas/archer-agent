import { z } from "zod";
import { getAddress } from "viem";
import { quoteBridges, fastBridgeProviders } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const bridgeQuoteSchema = z.object({
  sourceChainId: z.number().int(),
  destinationChainId: z.number().int(),
  sourceToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  destinationToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  amount: z.string().regex(/^\d+$/),
  sender: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  recipient: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  highValue: z.boolean().optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/chain/quotes/bridge — normalized bridge quotes (§24). */
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = bridgeQuoteSchema.parse(await request.json());
    const result = await quoteBridges(fastBridgeProviders(), {
      sourceChainId: input.sourceChainId,
      destinationChainId: input.destinationChainId,
      sourceToken: getAddress(input.sourceToken),
      destinationToken: getAddress(input.destinationToken),
      amount: BigInt(input.amount),
      sender: getAddress(input.sender),
      recipient: getAddress(input.recipient),
    }, { highValue: input.highValue ?? false });
    return Response.json(
      {
        quotes: result.quotes.map((quote) => ({
          provider: quote.provider,
          sourceChainId: quote.sourceChainId,
          destinationChainId: quote.destinationChainId,
          sourceToken: quote.sourceToken,
          destinationToken: quote.destinationToken,
          sourceAmount: quote.sourceAmount.toString(),
          expectedDestinationAmount: quote.expectedDestinationAmount.toString(),
          minimumDestinationAmount: quote.minimumDestinationAmount?.toString() ?? null,
          fees: quote.fees,
          estimatedDurationSeconds: quote.estimatedDurationSeconds ?? null,
          hasExecutionPlan: true,
        })),
        selected: result.selected
          ? { provider: result.selected.provider, expectedDestinationAmount: result.selected.expectedDestinationAmount.toString() }
          : null,
        chosenReason: result.chosenReason ?? null,
        failures: result.failures ?? [],
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
