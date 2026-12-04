import { eq } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/tokens — tokens from the dynamic registry (§15.8). */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const network = robinhoodChainNetwork();
    const tokens = await db
      .select()
      .from(schema.chainTokenRegistryEntry)
      .where(eq(schema.chainTokenRegistryEntry.chainId, network.id))
      .orderBy(schema.chainTokenRegistryEntry.symbol)
      .limit(500);
    return Response.json({ chainId: network.id, tokens }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
