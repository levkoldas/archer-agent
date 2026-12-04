import { z } from "zod";
import { getAddress } from "viem";
import { getChainClients, readContractMulti } from "@robinhood-agent/chain";
import { erc20Abi } from "@robinhood-agent/chain";
import { db, schema, readExternalRevision } from "@robinhood-agent/db";
import { eq } from "drizzle-orm";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/chain/accounts/:address/balances — ETH + ERC-20 balances for the
 * address. Public onchain reads; no brokerage connection required (§1).
 */
export async function GET(request: Request, context: { params: Promise<{ address: string }> }) {
  try {
    await requireSession(request);
    const { address } = paramsSchema.parse(await context.params);
    const account = getAddress(address);
    const network = robinhoodChainNetwork();
    const revision = await readExternalRevision({ kind: "chain_registry", id: `chain:${network.id}` });
    const client = getChainClients(network).public;
    const nativeBalance = await client.getBalance({ address: account });
    const tokens = await db.select().from(schema.chainTokenRegistryEntry).where(eq(schema.chainTokenRegistryEntry.chainId, network.id));
    const balanceResults = await readContractMulti(
      network,
      tokens.map((token) => ({
        address: getAddress(token.address),
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account],
      })),
      // Collection workload: raise viem's default 1024-byte ceiling so a
      // ~200-token registry rides one outer eth_call instead of ~15 (§13).
      { batchSize: 64_000 },
    );
    const tokenBalances = tokens
      .map((token, index) => ({
        token: {
          address: token.address,
          symbol: token.symbol,
          name: token.name,
          decimals: token.decimals,
          robinhoodUid: token.robinhoodUid,
          currentMultiplier: token.currentMultiplier,
          pendingMultiplier: token.pendingMultiplier,
        },
        status: balanceResults[index]?.success ? "available" : "unavailable",
        balance: balanceResults[index]?.success ? String(balanceResults[index].result) : null,
      }))
      .filter((entry) => entry.balance === null || BigInt(entry.balance) > 0n);
    if (revision !== await readExternalRevision({ kind: "chain_registry", id: `chain:${network.id}` })) throw new Error("Token registry changed during balance read; retry");
    const payload = {
      observedAt: new Date().toISOString(), freshUntil: new Date().toISOString(), readRevision: revision.toString(),
      partial: tokenBalances.some((entry) => entry.balance === null),
      address: account,
      chainId: network.id,
      nativeBalance: nativeBalance.toString(),
      tokenBalances,
    };
    return Response.json(payload, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
