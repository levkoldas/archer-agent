import type { getTradeIntent } from "@robinhood-agent/trade-service";

type TradeIntent = NonNullable<Awaited<ReturnType<typeof getTradeIntent>>>;

/** Expose the reviewed terms and their binding; never return raw broker payloads. */
export function toApprovalDetails(intent: TradeIntent) {
  const preview = intent.previewPayload && typeof intent.previewPayload === "object"
    ? (intent.previewPayload as Record<string, unknown>)
    : null;
  const common = {
    id: intent.id,
    symbol: intent.symbol,
    assetClass: intent.assetClass,
    side: intent.side,
    quantity: intent.quantity,
    orderType: intent.orderType,
    status: intent.status,
    previewHash: intent.previewHash,
    previewExpiresAt: intent.previewExpiresAt?.toISOString() ?? null,
    canRetryApproval: intent.canRetryApproval,
  };
  if (preview?.["kind"] === "cancel") {
    return {
      ...common,
      kind: "cancel" as const,
      robinhoodOrderId: typeof preview["orderId"] === "string" ? preview["orderId"] : null,
      observedState: typeof preview["observedState"] === "string" ? preview["observedState"] : null,
    };
  }
  return {
    ...common,
    kind: "trade" as const,
    notionalUsd: intent.notionalUsd,
    limitPrice: intent.limitPrice,
    stopPrice: intent.stopPrice,
    timeInForce: intent.timeInForce,
    preview: preview && {
      estimatedNotionalUsd: typeof preview["estimatedNotionalUsd"] === "string" ? preview["estimatedNotionalUsd"] : null,
      estimatedPrice: typeof preview["estimatedPrice"] === "string" ? preview["estimatedPrice"] : null,
      estimatedFeesUsd: typeof preview["estimatedFeesUsd"] === "string" ? preview["estimatedFeesUsd"] : null,
      warnings: Array.isArray(preview["warnings"])
        ? preview["warnings"].filter((warning): warning is string => typeof warning === "string")
        : [],
    },
  };
}

export type ApprovalDetails = ReturnType<typeof toApprovalDetails>;
