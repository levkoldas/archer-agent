import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { getAddress } from "viem";
import { db, schema } from "@robinhood-agent/db";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/accounts/:address/activity — onchain action history. */
export async function GET(request: Request, context: { params: Promise<{ address: string }> }) {
  try {
    const session = await requireSession(request);
    const { address } = paramsSchema.parse(await context.params);
    const account = getAddress(address);
    const chainId = robinhoodChainNetwork().id;
    const rows = await db
      .select()
      .from(schema.chainActionIntent)
      .where(
        and(
          eq(schema.chainActionIntent.userId, session.user.id),
          eq(schema.chainActionIntent.target, account),
          eq(schema.chainActionIntent.chainId, chainId),
        ),
      )
      .orderBy(desc(schema.chainActionIntent.createdAt))
      .limit(100);
    const transactions = await db
      .select()
      .from(schema.chainTransaction)
      // The chainId predicate lets the (chain_id, from, created_at) index
      // serve the from-scoped activity read; without it the query scanned the
      // whole table.
      .where(and(eq(schema.chainTransaction.from, account), eq(schema.chainTransaction.chainId, chainId)))
      .orderBy(desc(schema.chainTransaction.createdAt))
      .limit(100);
    return Response.json(
      { actions: rows.map((row) => ({ id: row.id, kind: row.kind, status: row.status, txHash: row.txHash, createdAt: row.createdAt })), transactions },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
