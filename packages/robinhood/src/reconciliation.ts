import type { RobinhoodMcpSession } from "./mcp-client.js";
import { z } from "zod";
import {
  findCryptoOrderForReconciliation,
  findEquityOrderForReconciliation,
  findOptionOrderForReconciliation,
} from "./index.js";

const reconciliationTargetSchema = z.object({
  assetClass: z.enum(["equity", "option", "crypto"]),
  symbol: z.string(),
  refId: z.string(),
  robinhoodOrderId: z.string().nullable().optional(),
});
type ReconciliationTarget = z.infer<typeof reconciliationTargetSchema>;

type ReconciliationOutcome =
  { resolved: false; state: "not_found" } | { resolved: true; state: string; brokerState: string; orderId: string };

/**
 * Read-only order-history reconciliation (§11.4, §11.6). Never issues a
 * placement call; it only queries Robinhood order history for the exact order.
 */
export async function reconcileBrokerOrder(
  userId: string,
  target: ReconciliationTarget,
  session?: RobinhoodMcpSession,
): Promise<ReconciliationOutcome> {
  const parsed = reconciliationTargetSchema.parse(target);
  const findOrder = parsed.assetClass === "equity"
    ? findEquityOrderForReconciliation
    : parsed.assetClass === "option"
      ? findOptionOrderForReconciliation
      : findCryptoOrderForReconciliation;
  const order = await findOrder(userId, {
    symbol: parsed.symbol,
    refId: parsed.refId,
    robinhoodOrderId: parsed.robinhoodOrderId ?? null,
  }, session);
  if (!order) return { resolved: false, state: "not_found" };
  const state = order.state.toLowerCase();
  return {
    resolved: true,
    state,
    brokerState: state,
    orderId: order.id,
  };
}
