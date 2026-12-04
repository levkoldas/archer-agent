import { z } from "zod";
import { getAddress } from "viem";
import { robinhoodChainNetwork, listStockTokens, readStockTokenPositions } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/chain/accounts/:address/positions — onchain positions including
 * Stock Tokens (raw balance, share-equivalent balance, multiplier) (§17.3).
 * All balances are read through one bounded multicall batch instead of one
 * serial eth_call per token.
 */
export async function GET(request: Request, context: { params: Promise<{ address: string }> }) {
  try {
    await requireSession(request);
    const { address } = paramsSchema.parse(await context.params);
    const account = getAddress(address);
    const network = robinhoodChainNetwork();
    const tokens = await listStockTokens(network);
    const positions = (await readStockTokenPositions(network, tokens, account)).map((position) => ({
      uid: position.token.uid,
      symbol: position.token.symbol,
      name: position.token.name,
      address: position.address,
      rawBalance: position.rawBalance.toString(),
      shareEquivalent: position.shareEquivalent.toFixed(),
      multiplier: position.multiplier?.toFixed() ?? null,
      pendingMultiplier: position.token.pendingMultiplier?.toFixed() ?? null,
      pendingMultiplierEffectiveAt: position.token.pendingMultiplierEffectiveAt,
      assetStatus: position.token.status,
    }));
    return Response.json(
      { address: account, chainId: network.id, stockTokenPositions: positions },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
