import { getStockTokenTradeBalances, TerminalTradeError } from "@robinhood-agent/chain-service";
import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { requireTerminalWallet, resolveTerminalAsset, resolveTerminalContext } from "@/lib/terminal-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const balanceQuerySchema = z.object({
  assetUid: z.string().min(1).max(128),
  walletAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  chainId: z.coerce.number().int().positive().optional(),
});

const BALANCES_CACHE_CONTROL = "private, no-store";

/**
 * GET /api/terminal/balances?assetUid=... — narrow Terminal balances (§51):
 * native ETH (gas), USDG and the selected Stock Token, read in parallel via
 * native getBalance + ERC-20 balance reads. ETH gas is never reserved from
 * the USDG trade balance.
 */
export async function GET(request: Request) {
  try {
    const context = await resolveTerminalContext(request);
    const walletAddress = requireTerminalWallet(context);
    const url = new URL(request.url);
    const input = balanceQuerySchema.parse({
      assetUid: url.searchParams.get("assetUid") ?? "",
      ...(url.searchParams.has("walletAddress") ? { walletAddress: url.searchParams.get("walletAddress") } : {}),
      ...(url.searchParams.has("chainId") ? { chainId: url.searchParams.get("chainId") } : {}),
    });
    if ((input.walletAddress && input.walletAddress.toLowerCase() !== walletAddress.toLowerCase()) || (input.chainId && input.chainId !== context.network.id)) throw new TerminalTradeError("wallet_not_connected");
    const asset = await resolveTerminalAsset(context, { assetUid: input.assetUid });

    const balances = await getStockTokenTradeBalances(
      context.network,
      walletAddress,
      asset.tokenAddress,
      asset.currentMultiplier,
    );

    const times = [balances.eth, balances.usdG, balances.stockToken].flatMap(value => value.observedAt ? [Date.parse(value.observedAt)] : []);
    const observedAt = times.length ? new Date(Math.min(...times)).toISOString() : null;
    return Response.json(
      {
        chainId: context.network.id,
        observedAt, freshUntil: new Date((observedAt ? Date.parse(observedAt) : Date.now()) + 15_000).toISOString(),
        partial: [balances.eth, balances.usdG, balances.stockToken].some(value => value.status === "unavailable"),
        walletAddress,
        asset: {
          uid: asset.uid,
          symbol: asset.symbol,
          tokenAddress: asset.tokenAddress,
        },
        balances,
        max: {
          buy: balances.usdG.balanceWei,
          sell: balances.stockToken.rawBalance,
        },
      },
      { headers: { "cache-control": BALANCES_CACHE_CONTROL } },
    );
  } catch (error) {
    return apiError(error);
  }
}
