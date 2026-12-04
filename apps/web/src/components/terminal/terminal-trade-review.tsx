"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiClientError, apiFetch, apiErrorMessage } from "@/lib/api";
import type { TerminalFirmQuoteResponse, TerminalPrepareResponse } from "@/lib/terminal";
import { terminalErrorCopy } from "@/lib/terminal";
import { TerminalQuoteSummary } from "./terminal-quote-summary";
import { TerminalTradeStatus } from "./terminal-trade-status";

type ReviewPhase =
  "reviewing" | "preparing" | "approval_pending" | "swap_pending" | "requote_required";

/**
 * Trade review (§40, §74). The firm quote is frozen in this panel — no
 * automatic aggregator polling while it is open. A countdown runs to the hard
 * effective expiry; on expiry the quote is unusable and the user explicitly
 * refreshes. After an allowance change (approval or reset) a fresh quote is
 * mandatory before the swap review can continue.
 */
export function TerminalTradeReview({
  quote,
  slippageBps,
  onRefresh,
  onBack,
  onTradeFinalized,
}: {
  quote: TerminalFirmQuoteResponse;
  slippageBps: number;
  onRefresh: () => void;
  onBack: () => void;
  onTradeFinalized?: () => void;
}) {
  const [phase, setPhase] = useState<ReviewPhase>("reviewing");
  const [intentId, setIntentId] = useState<string | null>(null);
  const [prepareError, setPrepareError] = useState<{ code?: string; status?: number; message?: string } | null>(null);
  const [expiresInSeconds, setExpiresInSeconds] = useState<number>();
  const expiryMs = Date.parse(quote.execution.expiresAt);
  const quoteExpired = expiresInSeconds === 0 || prepareError?.code === "quote_expired";
  const quoteActive = phase === "reviewing" || phase === "preparing";

  useEffect(() => {
    if (phase !== "reviewing" || quoteExpired) return;
    const tick = () => {
      const remaining = Math.ceil((expiryMs - Date.now()) / 1000);
      setExpiresInSeconds(remaining > 0 ? remaining : 0);
      if (!(remaining > 0)) window.clearInterval(timer);
    };
    const initialTick = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1_000);
    return () => {
      window.clearTimeout(initialTick);
      window.clearInterval(timer);
    };
  }, [expiryMs, phase, quoteExpired]);

  const approvalRequired = quote.execution.approvalRequired;

  async function prepareTrade() {
    if (phase !== "reviewing" || quoteExpired || !(Date.now() < expiryMs)) {
      if (phase === "reviewing") setExpiresInSeconds(0);
      return;
    }
    setPhase("preparing");
    setPrepareError(null);
    try {
      const response = await apiFetch<TerminalPrepareResponse>("/api/terminal/prepare", {
        method: "POST",
        body: JSON.stringify({ quoteHandle: quote.quoteHandle }),
      });
      setIntentId(response.intentId);
      setPhase(approvalRequired ? "approval_pending" : "swap_pending");
    } catch (error) {
      setPrepareError({
        ...(error instanceof ApiClientError ? { code: error.code, status: error.status } : {}),
        message: apiErrorMessage(error, "The trade could not be prepared."),
      });
      setPhase("reviewing");
    }
  }

  function handleApprovalFinalized() {
    setPhase("requote_required");
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/55 bg-card/45 p-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={onBack}
          disabled={phase === "preparing"}
        >
          <ArrowLeft className="size-3.5" /> Back to ticket
        </button>
        {quoteActive ? (
          <span
            className={`font-mono text-xs tabular-nums ${expiresInSeconds !== undefined && expiresInSeconds <= 10 ? "text-[#f36c78]" : "text-muted-foreground"}`}
            role="timer"
          >
            {phase === "preparing" ? "Preparing quote…" : quoteExpired ? "Expired" : expiresInSeconds === undefined ? "Checking quote expiry…" : `Quote expires ${expiresInSeconds}s`}
          </span>
        ) : null}
      </div>

      {quoteActive && !quoteExpired ? (
        <>
          <TerminalQuoteSummary quote={quote} slippageBps={slippageBps} />
          <Button onClick={() => void prepareTrade()} disabled={phase === "preparing" || expiresInSeconds === undefined}>
            {phase === "preparing" ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {approvalRequired ? "Review allowance change" : "Prepare swap"}
          </Button>
        </>
      ) : null}

      {prepareError ? (
        <p className="text-xs text-destructive" role="alert">
          {terminalErrorCopy(
            prepareError.code,
            prepareError.status ?? 500,
            prepareError.message ?? "Could not prepare this trade.",
          )}
        </p>
      ) : null}

      {phase === "approval_pending" && intentId ? (
        <>
          <TerminalTradeStatus
            intentId={intentId}
            label={quote.execution.approvalKind === "allowance_reset" ? "Allowance reset" : "Token allowance approval"}
            onConfirmed={handleApprovalFinalized}
          />
          <p className="text-[0.68rem] leading-relaxed text-muted-foreground">
            After the allowance action confirms, a fresh quote is mandatory before the swap can be reviewed.
          </p>
        </>
      ) : null}

      {phase === "swap_pending" && intentId ? (
        <TerminalTradeStatus
          intentId={intentId}
          label={`Swap ${quote.asset.symbol} Stock Token`}
          {...(onTradeFinalized ? { onConfirmed: onTradeFinalized } : {})}
        />
      ) : null}

      {phase === "requote_required" ? (
        <div className="flex flex-col items-center gap-3 py-4 text-center" role="status" aria-live="polite">
          <CheckCircle2 className="size-6 text-[#45e884]" aria-hidden />
          <p className="text-sm font-medium">Allowance confirmed</p>
          <p className="max-w-xs text-xs text-muted-foreground">
            The old swap quote is no longer executable. A fresh quote is required before you can review the swap.
          </p>
          <Button onClick={onRefresh}>
            <RefreshCw className="size-3.5" /> Request fresh quote
          </Button>
        </div>
      ) : null}

      {phase === "reviewing" && quoteExpired ? (
        <div className="flex flex-col items-center gap-3 py-4 text-center" role="alert" aria-live="polite">
          <AlertTriangle className="size-6 text-amber-300" aria-hidden />
          <p className="text-sm font-medium">Quote expired</p>
          <p className="max-w-xs text-xs text-muted-foreground">
            Provider quotes expire quickly. Refresh to get a current quote with the same amount.
          </p>
          <Button onClick={onRefresh}>
            <RefreshCw className="size-3.5" /> Refresh quote
          </Button>
        </div>
      ) : null}
    </div>
  );
}
