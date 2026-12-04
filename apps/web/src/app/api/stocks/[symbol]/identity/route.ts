import { z } from "zod";
import { readExternalRevision, resolveRhjStockTokenBySymbol, STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { NotFound } from "@robinhood-agent/shared";
import { requireSession } from "@/lib/session";
import { apiError } from "@/lib/api-errors";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ symbol: string }> }) {
  try {
    await requireSession(request);
    const { symbol } = z.object({ symbol: z.string().trim().min(1).max(16) }).parse(await context.params);
    const scope = { kind: "chain_registry" as const, id: `chain:${STOCK_TOKEN_CHAIN_ID}` };
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = await readExternalRevision(scope);
      const token = await resolveRhjStockTokenBySymbol(STOCK_TOKEN_CHAIN_ID, symbol.toUpperCase());
      if (before !== await readExternalRevision(scope)) continue;
      if (!token) throw new NotFound("Stock Token was not found in the canonical registry");
      return Response.json({ tokenAddress: token.tokenAddress, chainId: STOCK_TOKEN_CHAIN_ID, registryRevision: before }, { headers: { "cache-control": "private, no-store" } });
    }
    throw new Error("Registry changed concurrently; retry shortly");
  } catch (error) { return apiError(error); }
}
