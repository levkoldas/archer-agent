"use client";

import { AlertTriangle } from "lucide-react";
import type { TerminalFirmQuoteResponse } from "@robinhood-agent/shared";
import { formatTokenAmount } from "@/lib/terminal";
import { TerminalSourceBadge } from "./terminal-source-badge";

/**
 * Firm quote summary (§33, §40). Display-only: the browser never holds
 * executable calldata. Shows pay/expected/minimum, execution route, execution
 * price, RHJ buy/sell reference, slippage, approval kind, gas estimate and
 * quote expiry.
 */
export function TerminalQuoteSummary({
  quote,
  slippageBps,
}: {
  quote: TerminalFirmQuoteResponse;
  slippageBps: number;
}) {
  const outputDecimals = quote.output.decimals;
  const expected = formatTokenAmount(quote.output.expectedAmount, outputDecimals, 8);
  const minimum = quote.output.minimumAmount ? formatTokenAmount(quote.output.minimumAmount, outputDecimals, 8) : null;
  const routeLabel = `${quote.execution.provider}${quote.execution.routeKind ? ` · ${quote.execution.routeKind}` : ""}`;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">
            {quote.side === "buy" ? "Buy" : "Sell"} {quote.asset.symbol} Stock Token
          </h3>
          <p className="text-xs text-muted-foreground">
            {quote.side === "buy"
              ? `${quote.input.amount} USDG → ${expected} ${quote.asset.symbol}`
              : `${quote.input.amount} ${quote.asset.symbol} → ${expected} USDG`}
          </p>
        </div>
        <span className="font-mono text-[0.68rem] text-muted-foreground">Flow {quote.flowId.slice(0, 8)}</span>
      </div>

      <dl className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
        <Row label="You pay" value={`${quote.input.amount} ${quote.input.symbol}`} />
        <Row label="Expected" value={`${expected} ${quote.output.symbol}`} />
        {minimum ? <Row label="Minimum received" value={`${minimum} ${quote.output.symbol}`} /> : null}
        <Row label="Execution" value={routeLabel} />
        {quote.execution.expectedAveragePriceUsdG ? (
          <Row
            label="Execution price"
            value={`${quote.execution.expectedAveragePriceUsdG} USDG / ${quote.asset.symbol}`}
          />
        ) : null}
        {quote.reference.rhjBuyReferenceUsd ? (
          <Row
            label="RHJ buy reference"
            value={`$${Number.parseFloat(quote.reference.rhjBuyReferenceUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`}
          />
        ) : null}
        {quote.reference.rhjSellReferenceUsd ? (
          <Row
            label="RHJ sell reference"
            value={`$${Number.parseFloat(quote.reference.rhjSellReferenceUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`}
          />
        ) : null}
        <Row label="Slippage tolerance" value={`${(slippageBps / 100).toFixed(2)}%`} />
        <Row
          label="Approval"
          value={
            quote.execution.approvalKind === "none"
              ? "None required"
              : quote.execution.approvalKind === "allowance_reset"
                ? "Allowance reset required before swap"
                : "Allowance approval required before swap"
          }
        />
        {quote.execution.estimatedGasCostEth ? (
          <Row label="Estimated network cost" value={`${quote.execution.estimatedGasCostEth} ETH`} />
        ) : null}
        <Row
          label="Quote expires"
          value={quote.execution.expiresAt ? new Date(quote.execution.expiresAt).toLocaleTimeString() : "—"}
        />
      </dl>

      {quote.warnings.map((warning) => (
        <div
          key={warning.code}
          className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
          role="status"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {warning.message}
        </div>
      ))}

      <TerminalSourceBadge
        source="execution"
        generatedAt={quote.execution.quotedAt}
        label={`Route: ${quote.execution.provider}`}
      />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium">{value}</dd>
    </div>
  );
}
