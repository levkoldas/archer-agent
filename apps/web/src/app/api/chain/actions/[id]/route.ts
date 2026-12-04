import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { NotFound } from "@robinhood-agent/shared";
import { getChainActionIntent } from "@robinhood-agent/chain-service";
import { db, schema } from "@robinhood-agent/db";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { buildChainReview } from "@/lib/chain-review";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/actions/:id — one action intent with approval/attempts and
 * the server-built economic review (ReviewDTO). */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const intent = await getChainActionIntent(session.user.id, id);
    if (!intent) throw new NotFound("Chain action was not found");
    const executionAccount = intent.executionAccountId
      ? (
          await db
            .select({ address: schema.chainExecutionAccount.address })
            .from(schema.chainExecutionAccount)
            .where(
              and(
                eq(schema.chainExecutionAccount.id, intent.executionAccountId),
                eq(schema.chainExecutionAccount.userId, session.user.id),
                eq(schema.chainExecutionAccount.chainId, intent.chainId),
                eq(schema.chainExecutionAccount.status, "active"),
              ),
            )
            .limit(1)
        )[0]
      : undefined;
    let review: unknown = null;
    try {
      const network = robinhoodChainNetwork();
      review = await buildChainReview(network, intent);
    } catch {
      review = null; // review is best-effort display data; the intent remains authoritative
    }
    return Response.json(
      { intent: { ...intent, executionAccountAddress: executionAccount?.address ?? null }, review },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
