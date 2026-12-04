import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/terminal/activity — Terminal activity built from the existing
 * chain-action source of truth (§71). Filters to `originSurface=terminal`,
 * groups prerequisite approvals and the final swap into one customer flow by
 * `flowId`. No separate terminal_trades ledger exists.
 */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const url = new URL(request.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50), 1), 250);

    const rows = await db
      .select({
        id: schema.chainActionIntent.id,
        kind: schema.chainActionIntent.kind,
        actionClass: schema.chainActionIntent.actionClass,
        status: schema.chainActionIntent.status,
        txHash: schema.chainActionIntent.txHash,
        quoteProvider: schema.chainActionIntent.quoteProvider,
        originSurface: schema.chainActionIntent.originSurface,
        originMetadata: schema.chainActionIntent.originMetadata,
        createdAt: schema.chainActionIntent.createdAt,
        updatedAt: schema.chainActionIntent.updatedAt,
      })
      .from(schema.chainActionIntent)
      .where(
        and(
          eq(schema.chainActionIntent.userId, session.user.id),
          eq(schema.chainActionIntent.originSurface, "terminal"),
        ),
      )
      .orderBy(desc(schema.chainActionIntent.createdAt))
      .limit(Math.min(Math.max(limit * 4, 50), 1_000));

    const flows = new Map<
      string,
      {
        flowId: string;
        side: string;
        symbol: string;
        assetUid: string;
        createdAt: string;
        updatedAt: string;
        actions: Array<Record<string, unknown>>;
      }
    >();
    for (const row of rows) {
      const metadata = row.originMetadata ?? {};
      const flowId = typeof metadata["flowId"] === "string" ? metadata["flowId"] : null;
      const side = typeof metadata["side"] === "string" ? metadata["side"] : "buy";
      const assetUid = typeof metadata["assetUid"] === "string" ? metadata["assetUid"] : "";
      const symbol = typeof metadata["symbol"] === "string" ? metadata["symbol"] : assetUid.slice(0, 6).toUpperCase();
      if (!flowId) continue;
      let flow = flows.get(flowId);
      if (!flow) {
        flow = {
          flowId,
          side,
          symbol,
          assetUid,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          actions: [],
        };
        flows.set(flowId, flow);
      }
      flow.actions.push({
        intentId: row.id,
        kind: row.kind,
        actionClass: row.actionClass,
        status: row.status,
        txHash: row.txHash,
        quoteProvider: row.quoteProvider,
        createdAt: row.createdAt.toISOString(),
      });
      if (row.updatedAt.toISOString() > flow.updatedAt) flow.updatedAt = row.updatedAt.toISOString();
    }

    const items = [...flows.values()].slice(0, limit).map((flow) => {
      const finalStatus = terminalStatusForFlow(flow.actions);
      return {
        flowId: flow.flowId,
        side: flow.side,
        symbol: flow.symbol,
        assetUid: flow.assetUid,
        createdAt: flow.createdAt,
        updatedAt: flow.updatedAt,
        actions: flow.actions,
        finalStatus,
      };
    });

    return Response.json({ items }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

function terminalStatusForFlow(actions: Array<{ status?: string }>): string {
  const statuses = actions.map((action) => action.status ?? "unknown");
  if (statuses.includes("finalized")) return "finalized";
  if (statuses.includes("reverted")) return "reverted";
  if (statuses.includes("failed")) return "failed";
  if (statuses.includes("submitted") || statuses.includes("soft_confirmed") || statuses.includes("posted_to_l1")) {
    return "confirming";
  }
  if (statuses.includes("awaiting_approval") || statuses.includes("approved")) return "pending";
  if (statuses.includes("cancelled") || statuses.includes("expired")) return "cancelled";
  if (statuses.includes("reconciliation_required") || statuses.includes("unknown")) return "reconciling";
  return statuses[0] ?? "pending";
}
