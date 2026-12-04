import { getTradingPolicy, tradingPolicyUpdateSchema, updateTradingPolicy } from "@robinhood-agent/trade-service";
import { AUTONOMOUS_DISCLOSURE_VERSION } from "@robinhood-agent/config";
import { AUTONOMOUS_DISCLOSURE_TEXT } from "@robinhood-agent/config";
import { apiError } from "@/lib/api-errors";
import { ipHash, requireSession, requireStepUpWithin } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const policy = await getTradingPolicy(session.user.id);
    return Response.json(
      {
        mode: policy.mode,
        equitiesEnabled: policy.equitiesEnabled,
        optionsEnabled: policy.optionsEnabled,
        cryptoEnabled: policy.cryptoEnabled,
        maxSingleOrderNotional: policy.maxSingleOrderNotional,
        maxDailyPlacedNotional: policy.maxDailyPlacedNotional,
        maxOpenOrders: policy.maxOpenOrders,
        allowMarketOrders: policy.allowMarketOrders,
        confirmationTtlSeconds: policy.confirmationTtlSeconds,
        autonomousEquitiesEnabled: policy.autonomousEquitiesEnabled,
        autonomousCryptoEnabled: policy.autonomousCryptoEnabled,
        autonomousDisclosureVersion: policy.autonomousDisclosureVersion,
        autonomousAcknowledgedAt: policy.autonomousAcknowledgedAt,
        disclosureText: AUTONOMOUS_DISCLOSURE_TEXT,
        disclosureVersion: AUTONOMOUS_DISCLOSURE_VERSION,
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

/**
 * Policy update (§11.2). A change that increases autonomous authority requires
 * recent step-up authentication (§13.4); a decrease or emergency disable
 * applies immediately.
 */
export async function PUT(request: Request) {
  try {
    const session = await requireSession(request);
    const input = tradingPolicyUpdateSchema.parse(await request.json());
    const current = await getTradingPolicy(session.user.id);
    const increasingAuthority =
      (!current.autonomousEquitiesEnabled && input.autonomousEquitiesEnabled) ||
      (!current.autonomousCryptoEnabled && input.autonomousCryptoEnabled) ||
      (current.mode === "confirm_all" && input.mode === "autonomous_limited");
    if (increasingAuthority) requireStepUpWithin(session);
    await updateTradingPolicy(session.user.id, input, {
      freshSessionCreatedAt: new Date(session.session.createdAt),
      ipHash: ipHash(request),
      stepUpVerified: true,
    });
    return Response.json({ updated: true });
  } catch (error) {
    return apiError(error);
  }
}
