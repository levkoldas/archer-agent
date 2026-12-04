import { z } from "zod";
import { getAddress } from "viem";
import {
  assertQuoteFresh,
  createChainActionIntentFromProposal,
  getChainActionIntentByIdempotencyKey,
  getCachedStockTokenRhjPrice,
  isRhjQuoteFresh,
  loadStoredTerminalQuote,
  prepareChainAction,
  recordTerminalMetric,
  resolveStockTokenTradeAsset,
  resolveStockTokenTradeCapability,
  requireTerminalSideCapability,
  terminalQuoteIntentIdempotencyKey,
  TerminalTradeError,
  verifyQuoteMaterial,
} from "@robinhood-agent/chain-service";
import { getRhjUnderlyingQuote } from "@robinhood-agent/robinhood-chain";
import type { ChainPolicyClass } from "@robinhood-agent/chain-service";
import { getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireTerminalWallet, resolveTerminalContext } from "@/lib/terminal-server";

const log = createLogger({ component: "terminal-prepare" });

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const prepareSchema = z.object({
  quoteHandle: z.string().regex(/^[0-9a-f]{64}$/, "invalid quote handle"),
});

const MAX_PREPARE_BODY_BYTES = 2_048;

/**
 * POST /api/terminal/prepare — create and deterministically prepare the chain
 * action intent from the server-stored firm quote (§38). The browser supplies
 * only the opaque quote handle; every executable field comes from the stored
 * material after re-verification (owner, wallet, expiry, material hash,
 * canonical asset, active status, halt state, multiplier, eligibility).
 * Double-prepare is idempotent through a quote-handle-derived client
 * idempotency key (§36).
 */
export async function POST(request: Request) {
  try {
    const context = await resolveTerminalContext(request);
    const walletAddress = requireTerminalWallet(context);
    const input = await parseJsonRequest(request, prepareSchema, {
      maxBytes: MAX_PREPARE_BODY_BYTES,
      source: "terminal_prepare",
    });

    const stored = await loadStoredTerminalQuote(input.quoteHandle);
    if (!stored) {
      void recordTerminalMetric("quote_expired_total");
      throw new TerminalTradeError("quote_expired");
    }
    if (stored.userId !== context.userId) {
      throw new TerminalTradeError("asset_not_found", "This quote is not available for your account.", 404);
    }
    if (getAddress(stored.walletAddress) !== getAddress(walletAddress)) {
      throw new TerminalTradeError("wallet_mismatch");
    }
    if (stored.chainId !== 4663) throw new TerminalTradeError("wrong_chain");
    assertQuoteFresh(stored);
    if (!verifyQuoteMaterial(stored)) {
      void recordTerminalMetric("quote_expired_total");
      throw new TerminalTradeError("quote_expired", "The quote material changed; request a fresh quote.");
    }

    // Re-resolve the RHJ asset by UID (§38 step 10-12).
    const asset = await resolveStockTokenTradeAsset(context.network, { uid: stored.assetUid });
    if (getAddress(asset.tokenAddress) !== getAddress(stored.stockTokenAddress)) {
      throw new TerminalTradeError("asset_not_canonical");
    }
    if (asset.status !== "active") throw new TerminalTradeError("asset_inactive");
    if (asset.currentMultiplier !== stored.currentMultiplier) {
      // Multiplier changed between firm quote and preparation → invalidate
      // quote, force a new quote + review (§26).
      throw new TerminalTradeError("quote_expired", "The Stock Token multiplier changed; request a fresh quote.");
    }

    // RHJ safety freshness (§39): reuse the worker snapshot when fresh enough,
    // otherwise refresh through the shared RHJ client.
    const env = getEnv();
    const cachedSnapshot = await getCachedStockTokenRhjPrice(context.network.id, asset.symbol).catch(() => null);
    const maxSafetyAgeMs = env.STOCK_TOKEN_TERMINAL_MAX_RHJ_SAFETY_AGE_SECONDS * 1000;
    let halted: boolean;
    if (cachedSnapshot?.tokenAddress.toLowerCase() === asset.tokenAddress.toLowerCase() &&
        isRhjQuoteFresh(cachedSnapshot.quote.generatedAt, cachedSnapshot.observedAt, maxSafetyAgeMs)) {
      halted = cachedSnapshot.quote.isTradingHalt !== false;
    } else {
      try {
        const fresh = await getRhjUnderlyingQuote(asset.symbol, {
          mode: "strict",
          deployment: { chainId: context.network.id, tokenAddress: asset.tokenAddress },
        });
        if (!isRhjQuoteFresh(fresh.generatedAt, fresh.observedAt, maxSafetyAgeMs)) {
          throw new Error("RHJ underlying quote is stale");
        }
        halted = fresh.isTradingHalt !== false;
      } catch (cause) {
        log.warn({ err: cause, symbol: asset.symbol }, "terminal quote safety refresh failed");
        throw new TerminalTradeError(
          "provider_unavailable",
          "Robinhood's underlying quote is unavailable; the trade fails closed without fresh status.",
        );
      }
    }
    if (halted) throw new TerminalTradeError("asset_halted");

    // Re-evaluate side-specific eligibility (§38 step 13).
    const capability = await resolveStockTokenTradeCapability(context.userId);
    requireTerminalSideCapability(capability, stored.side, "execute");

    // An upstream refresh may have consumed the remainder of the firm quote.
    assertQuoteFresh(stored);

    // Idempotent intent creation (§36): the client idempotency key is derived
    // from the quote handle, so a double-click returns the same intent.
    const idempotencyKey = terminalQuoteIntentIdempotencyKey(input.quoteHandle);
    const existing = await getChainActionIntentByIdempotencyKey(context.userId, idempotencyKey);
    let intentId: string;
    if (existing) {
      intentId = existing.id;
    } else {
      try {
        const created = await createChainActionIntentFromProposal(context.userId, stored.actionProposal.proposalId, {
          chainId: 4663,
          ...(context.executionAccountId ? { executionAccountId: context.executionAccountId } : {}),
          actionClass: stored.actionProposal.actionClass as ChainPolicyClass,
          kind: stored.actionProposal.kind,
          executionAccountAddress: getAddress(walletAddress),
          clientIdempotencyKey: idempotencyKey,
          source: "direct_ui",
          originSurface: "terminal",
          originMetadata: {
            originSurface: "terminal",
            flowId: stored.flowId,
            assetUid: stored.assetUid,
            symbol: asset.symbol,
            side: stored.side,
          },
        });
        intentId = created.id;
      } catch (error) {
        // A concurrent prepare may have already consumed this proposal.
        const raced = await getChainActionIntentByIdempotencyKey(context.userId, idempotencyKey);
        if (!raced) throw error;
        intentId = raced.id;
      }
    }

    const prepared = await prepareChainAction(context.userId, intentId, {
      network: context.network,
      executionAccountAddress: getAddress(walletAddress),
      ...(stored.slippageBps !== undefined ? { slippageBps: stored.slippageBps } : {}),
    });

    void recordTerminalMetric("prepare_total", { status: prepared.status });
    if (prepared.status === "simulation_failed") {
      void recordTerminalMetric("simulation_failure_total", { code: "simulation_failed" });
    }

    log.info(
      {
        flowId: stored.flowId,
        assetUid: stored.assetUid,
        side: stored.side,
        provider: stored.provider,
        status: prepared.status,
        actionIntentId: prepared.intent.id,
        actionClass: prepared.intent.actionClass,
      },
      "terminal trade prepared",
    );

    return Response.json(
      {
        intentId: prepared.intent.id,
        status: prepared.status,
        kind: prepared.intent.kind,
        actionClass: prepared.intent.actionClass,
        digest: prepared.digest ?? null,
        denial: prepared.denial ?? null,
        expiresAt: prepared.intent.approvalExpiresAt?.toISOString() ?? null,
        flowId: stored.flowId,
        message:
          prepared.status === "awaiting_approval"
            ? "The trade is ready for your approval in the review panel. Nothing has been submitted."
            : prepared.status === "approved"
              ? "The trade is approved within your saved limits."
              : "The trade could not be prepared.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
