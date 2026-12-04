import { z } from "zod";
import {
  acquireTerminalQuotePermit,
  quoteStockTokenTrade,
  recordTerminalMetric,
  resolveStockTokenTradeCapability,
  storeTerminalQuote,
  terminalFlowOwnedBy,
  TerminalTradeError,
} from "@robinhood-agent/chain-service";
import { readTokenMetadata, getChainClients } from "@robinhood-agent/chain";
import { decimal } from "@robinhood-agent/shared";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireTerminalWallet, resolveTerminalContext } from "@/lib/terminal-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const terminalQuoteRequestSchema = z.object({
  assetUid: z.string().min(1).max(128),
  side: z.enum(["buy", "sell"]),
  inputAmount: z.string().regex(/^\d+(?:\.\d+)?$/, "human decimal source amount"),
  slippageBps: z.number().int().min(0).max(10_000).optional(),
  /** Prior flow id (re-quote after an approval) — server-validated ownership. */
  flowId: z.string().uuid().optional(),
});

const MAX_QUOTE_BODY_BYTES = 8_192;

/**
 * POST /api/terminal/quote — firm executable quote (§29). The browser only
 * submits asset UID, side, human amount and slippage preference; the server
 * derives pair direction, canonical tokens, decimals, balances, provider
 * routes, allowance requirements and the executable plan, then stores the
 * material behind an opaque quote handle. Never returns executable calldata.
 */
export async function POST(request: Request) {
  try {
    const context = await resolveTerminalContext(request);
    const walletAddress = requireTerminalWallet(context);
    const input = await parseJsonRequest(request, terminalQuoteRequestSchema, {
      maxBytes: MAX_QUOTE_BODY_BYTES,
      source: "terminal_quote",
    });
    await acquireTerminalQuotePermit(context.userId);
    const slippageBps = input.slippageBps ?? 50;

    const capability = await resolveStockTokenTradeCapability(context.userId);
    const quote = await quoteStockTokenTrade({
      userId: context.userId,
      network: context.network,
      assetLookup: { uid: input.assetUid },
      side: input.side,
      inputAmount: input.inputAmount,
      slippageBps,
      walletAddress,
      capability,
    });

    const selected = quote.routerResult.selected;
    const selectedAction = quote.selectedAction;
    if (!selected || !selectedAction) {
      const failures = quote.routerResult.failures ?? [];
      const allNoRoute =
        failures.length > 0 &&
        failures.every((failure) => failure.code === "no_liquidity" || failure.code === "unsupported_pair");
      if (allNoRoute) {
        throw new TerminalTradeError("no_liquidity");
      }
      throw new TerminalTradeError("no_executable_route");
    }

    // A re-quote after an approval continues the same customer flow (§37):
    // reuse the previous flow id only when this user owns it.
    let flowId: string | undefined;
    if (input.flowId) {
      const owned = await terminalFlowOwnedBy(input.flowId, context.userId).catch(() => false);
      if (owned) {
        flowId = input.flowId;
        void recordTerminalMetric("requote_after_approval_total", { side: quote.side });
      }
    }
    const stored = await storeTerminalQuote(
      {
        schemaVersion: 1,
        userId: context.userId,
        walletAddress,
        chainId: 4663,
        assetUid: quote.asset.uid,
        stockTokenAddress: quote.asset.tokenAddress,
        side: quote.side,
        inputToken: quote.sourceToken,
        outputToken: quote.destinationToken,
        inputAmountBaseUnits: quote.inputAmount.toString(),
        inputAmountHuman: quote.inputAmountHuman,
        slippageBps,
        provider: selected.provider,
        routeKind: selected.routeKind ?? null,
        actionProposal: {
          proposalId: selectedAction.proposal.proposalId,
          kind: selectedAction.proposal.kind,
          actionClass: selectedAction.proposal.actionClass,
          expiresAt: selectedAction.proposal.expiresAt,
        },
        currentMultiplier: quote.asset.currentMultiplier,
        rhjReferenceGeneratedAt: quote.reference.underlying.generatedAt,
        rhjTradingHalt: quote.reference.underlying.isTradingHalt !== false,
      },
      flowId,
    );

    // Output decimals: read the destination token metadata (USDG or ST).
    const outputMetadata = await readTokenMetadata(context.network, quote.destinationToken, "erc20");
    const outputDecimals = outputMetadata.decimals;
    if (outputDecimals === undefined) throw new Error("Token decimals unavailable; request a fresh quote");
    const outputSymbol = outputMetadata.symbol ?? (quote.side === "buy" ? quote.asset.symbol : "USDG");

    // Execution price (USDG per Stock Token) — display arithmetic only.
    let expectedAveragePriceUsdG: string | null = null;
    try {
      if (selected.buyAmount > 0n && selected.sellAmount > 0n) {
        expectedAveragePriceUsdG = decimal(selected.buyAmount.toString())
          .div(selected.sellAmount.toString())
          .toDecimalPlaces(6)
          .toFixed();
      }
    } catch {
      expectedAveragePriceUsdG = null;
    }

    // Estimated gas cost in ETH: gasEstimate × fee per gas (§48).
    let estimatedGasCostEth: string | null = null;
    try {
      if (selected.gasEstimate) {
        const feeData = await getChainClients(context.network)
          .public.estimateFeesPerGas()
          .catch(() => null);
        const maxFeePerGas = feeData?.maxFeePerGas ?? 0n;
        if (maxFeePerGas > 0n) {
          estimatedGasCostEth = decimal(selected.gasEstimate.toString())
            .mul(maxFeePerGas.toString())
            .div("1e18")
            .toDecimalPlaces(8)
            .toFixed();
        }
      }
    } catch {
      estimatedGasCostEth = null;
    }

    const approvalKind =
      selectedAction.type === "approval"
        ? selectedAction.nextAction === "reset_allowance_then_requote"
          ? ("allowance_reset" as const)
          : ("approval" as const)
        : ("none" as const);

    const inputDecimals = quote.sourceDecimals;
    const inputSymbol = quote.side === "buy" ? "USDG" : quote.asset.symbol;

    const alternatives = quote.routerResult.quotes
      .filter((item) => item.provider !== selected.provider)
      .map((item) => ({
        provider: item.provider,
        routeKind: item.routeKind ?? null,
        expectedOutput: item.buyAmount.toString(),
        minimumOutput: item.minimumBuyAmount?.toString() ?? null,
      }));

    const failures = quote.routerResult.failures ?? [];
    const providerFailures = failures.map((failure) => ({
      provider: failure.provider,
      code: failure.code,
      customerMessage: customerMessageForFailure(failure.code),
    }));

    const warnings: Array<{ code: string; message: string }> = [];
    if (quote.asset.pendingMultiplier) {
      warnings.push({
        code: "pending_multiplier",
        message:
          "Corporate action pending: the Stock Token share-equivalent multiplier is scheduled to change. Raw token balances and swap amounts are unaffected.",
      });
    }
    if (selected.approval) {
      warnings.push({
        code: "approval_required",
        message:
          "An allowance approval is required first. After it confirms, a fresh quote is required before the swap can be reviewed.",
      });
    }

    void recordTerminalMetric("quote_requests_total", { provider: selected.provider, status: "ok" });
    void recordTerminalMetric("route_selected_total", {
      provider: selected.provider,
      route_kind: selected.routeKind ?? "unknown",
    });
    void recordTerminalMetric("review_total", { side: quote.side });
    for (const failure of failures) {
      if (failure.code === "rate_limited") {
        void recordTerminalMetric("provider_rate_limited_total", { provider: failure.provider });
      }
    }
    if (selected.approval) {
      void recordTerminalMetric("approval_required_total");
      if (selectedAction.nextAction === "reset_allowance_then_requote") {
        void recordTerminalMetric("allowance_reset_total");
      }
    }

    return Response.json(
      {
        quoteHandle: stored.quoteHandle,
        flowId: stored.flowId,
        asset: {
          uid: quote.asset.uid,
          symbol: quote.asset.symbol,
          name: quote.asset.name,
          tokenAddress: quote.asset.tokenAddress,
          currentMultiplier: quote.asset.currentMultiplier ?? "1",
        },
        side: quote.side,
        input: {
          symbol: inputSymbol,
          amount: quote.inputAmountHuman,
          amountBaseUnits: quote.inputAmount.toString(),
          decimals: inputDecimals,
        },
        output: {
          symbol: outputSymbol,
          expectedAmount: selected.buyAmount.toString(),
          minimumAmount: selected.minimumBuyAmount?.toString() ?? null,
          decimals: outputDecimals,
        },
        execution: {
          provider: selected.provider,
          routeKind: selected.routeKind ?? null,
          protocolPath: selected.protocolPath,
          expectedAveragePriceUsdG,
          gasEstimate: selected.gasEstimate?.toString() ?? null,
          estimatedGasCostEth,
          approvalRequired: Boolean(selected.approval),
          approvalKind,
          quotedAt: stored.createdAt,
          expiresAt: stored.expiresAt,
        },
        reference: {
          rhjBuyReferenceUsd: quote.reference.tokenReference.buyReferenceUsd,
          rhjSellReferenceUsd: quote.reference.tokenReference.sellReferenceUsd,
          generatedAt: quote.reference.underlying.generatedAt,
        },
        alternatives,
        providerFailures,
        warnings,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

function customerMessageForFailure(code: string): string {
  const map: Record<string, string> = {
    rate_limited: "This execution provider is temporarily busy. Try refreshing the quote.",
    provider_unauthorized: "An execution provider could not be authenticated.",
    provider_circuit_open: "This execution provider is temporarily unhealthy and was not queried.",
    provider_unavailable: "An execution provider is temporarily unavailable.",
    provider_api_error: "An execution provider returned an invalid response.",
    unsupported_provider_flow: "This execution provider flow is not supported.",
    unsupported_pair: "This execution provider does not support the requested pair.",
    invalid_request: "The execution provider rejected the request.",
    no_liquidity: "No executable liquidity found.",
  };
  return map[code] ?? "This execution provider could not complete the request.";
}
