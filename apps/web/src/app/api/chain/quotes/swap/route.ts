import { z } from "zod";
import { getAddress } from "viem";
import { robinhoodChainNetwork, quoteSwaps } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const swapQuoteSchema = z.object({
  sellToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  buyToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  sellAmount: z.string().regex(/^\d+$/),
  taker: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  slippageBps: z.number().int().min(0).max(10_000).optional(),
  provider: z.enum(["best", "uniswap", "uniswapx"]).optional(),
  gasless: z.boolean().optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/chain/quotes/swap — normalized swap quotes from all providers (§21). */
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = swapQuoteSchema.parse(await request.json());
    const network = robinhoodChainNetwork();
    const result = await quoteSwaps(network, {
      chainId: network.id,
      sellToken: getAddress(input.sellToken),
      buyToken: getAddress(input.buyToken),
      sellAmount: BigInt(input.sellAmount),
      taker: getAddress(input.taker),
      ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
    });
    return Response.json(
      {
        chainId: network.id,
        quotes: result.quotes.map((quote) => ({
          provider: quote.provider,
          sellToken: quote.sellToken,
          buyToken: quote.buyToken,
          sellAmount: quote.sellAmount.toString(),
          buyAmount: quote.buyAmount.toString(),
          minimumBuyAmount: quote.minimumBuyAmount?.toString() ?? null,
          gasEstimate: quote.gasEstimate?.toString() ?? null,
          protocolPath: quote.protocolPath,
          quoteId: quote.quoteId ?? null,
          expiresAt: quote.expiresAt?.toISOString() ?? null,
          hasExecutionPlan: Boolean(quote.executionPlan),
        })),
        selected: result.selected
          ? {
              provider: result.selected.provider,
              buyAmount: result.selected.buyAmount.toString(),
              minimumBuyAmount: result.selected.minimumBuyAmount?.toString() ?? null,
            }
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
