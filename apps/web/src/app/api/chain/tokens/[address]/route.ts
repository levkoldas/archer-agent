import { z } from "zod";
import { getAddress } from "viem";
import { readTokenMetadata, readErc20Balance, readErc20Allowance } from "@robinhood-agent/chain";
import { robinhoodChainNetwork, findRegistryEntry } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/tokens/:address — token metadata + registry status. */
export async function GET(request: Request, context: { params: Promise<{ address: string }> }) {
  try {
    await requireSession(request);
    const { address } = paramsSchema.parse(await context.params);
    const token = getAddress(address);
    const network = robinhoodChainNetwork();
    const metadata = await readTokenMetadata(network, token, "erc20", "normal");
    const registryEntry = findRegistryEntry(network.id, token);
    const zeroAddress = "0x0000000000000000000000000000000000000000";
    const holder = (request.headers.get("x-wallet-address") ?? "").match(/^0x[0-9a-fA-F]{40}$/)
      ? getAddress(request.headers.get("x-wallet-address") as string)
      : null;
    const balance = holder ? (await readErc20Balance(network, token, holder).catch(() => 0n)).toString() : null;
    const allowance = holder
      ? (await readErc20Allowance(network, token, holder, zeroAddress).catch(() => 0n)).toString()
      : null;
    return Response.json(
      { address: token, metadata, registry: registryEntry ?? null, balance, allowance },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
