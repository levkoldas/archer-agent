"use client";
import { useQueryScope } from "@/lib/query-scope";
import { formatTime } from "@/lib/datetime";

import { useMemo, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import {
  formatEthBalance,
  formatTokenAmount,
  formatUsdG,
  terminalErrorCopy,
  type TerminalBalancesResponse,
  type TerminalMarketResponse,
  type TerminalSide,
} from "@/lib/terminal";

/**
 * Trade ticket (§27, §54). BUY pays USDG → Stock Token; SELL pays the Stock
 * Token → USDG. The live indicative estimate uses ONLY local market state
 * (selected DEX pair price) and is explicitly labelled "Market estimate — not
 * an executable quote". Firm provider quoting happens only when the user
 * clicks Review trade (§28 Level B).
 */
export function TerminalTradeTicket({
  assetUid,
  market,
  side,
  onSideChange,
  onReviewTrade,
  requestingQuote,
  quoteError,
  disabledReason,
}: {
  assetUid: string;
  market: TerminalMarketResponse | undefined;
  side: TerminalSide;
  onSideChange: (side: TerminalSide) => void;
  onReviewTrade: (side: TerminalSide, amount: string, slippageBps: number) => void;
  requestingQuote: boolean;
  quoteError: { code?: string; status?: number; message?: string } | null;
  disabledReason?: string | null;
}) {
  const queryKeys = useQueryKeys();
  const scope = useQueryScope();
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(50);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const balances = useApiQuery<TerminalBalancesResponse>(
    queryKeys.terminalBalances(assetUid),
    `/api/terminal/balances?assetUid=${encodeURIComponent(assetUid)}&walletAddress=${encodeURIComponent(scope.executionWallet)}&chainId=${scope.networkChainId}`,
    { staleTime: 5_000, refetchInterval: 15_000, enabled: Boolean(assetUid) && scope.executionWallet !== "none" },
  );
  const policy = useApiQuery<{ policy: { maximumSlippageBps: number } }>(
    queryKeys.chainPolicy,
    "/api/settings/chain-policy",
    { staleTime: 60_000 },
  );

  const isBuy = side === "buy";
  const symbol = isBuy ? "USDG" : (market?.asset.symbol ?? "");
  const payDecimals = (isBuy ? balances.data?.balances.usdG.decimals : balances.data?.balances.stockToken.decimals) ?? null;
  const availableWei = (isBuy ? balances.data?.max.buy : balances.data?.max.sell) ?? null;
  const availableHuman = availableWei !== null && payDecimals !== null ? formatTokenAmount(availableWei, payDecimals, 6) : "Unavailable";

  const maxSlippageBps = Math.min(policy.data?.policy.maximumSlippageBps ?? 100, 1_000);
  const effectiveSlippageBps = Math.min(slippageBps, maxSlippageBps);

  const dexPrice = market?.dex?.priceUsdG ?? null;
  const indicative = useMemo(() => {
    if (!dexPrice || !amount || Number.isNaN(Number.parseFloat(amount))) return null;
    const parsed = Number.parseFloat(amount);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    const price = Number.parseFloat(dexPrice);
    if (!Number.isFinite(price) || price <= 0) return null;
    return isBuy ? parsed / price : parsed * price;
  }, [amount, dexPrice, isBuy]);

  function applyFraction(fraction: number) {
    if (availableWei === null || payDecimals === null || balances.isError) return;
    try {
      const available = BigInt(availableWei);
      const applied = (available * BigInt(Math.round(fraction * 100))) / 100n;
      setAmount(formatTokenAmount(applied.toString(), payDecimals, 6));
    } catch {
      // invalid amount input state; leave untouched
    }
  }

  const canReview = amount.trim().length > 0 && !requestingQuote && !disabledReason && !balances.isError && availableWei !== null && payDecimals !== null;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/55 bg-card/45 p-4">
      <div
        className="grid grid-cols-2 gap-1 rounded-lg bg-secondary/40 p-1"
        role="tablist"
        aria-label="Trade direction"
      >
        {(["buy", "sell"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={side === value}
            className={`rounded-md py-1.5 text-sm font-semibold transition-colors ${
              side === value
                ? value === "buy"
                  ? "bg-[#45e884]/15 text-[#45e884]"
                  : "bg-[#f36c78]/15 text-[#f36c78]"
                : "text-muted-foreground hover:text-foreground"
            }`}
            disabled={requestingQuote}
            onClick={() => {
              if (value === side) return;
              setAmount("");
              onSideChange(value);
            }}
          >
            {value === "buy" ? "Buy" : "Sell"} Stock Token
          </button>
        ))}
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">
          {isBuy ? "Pay" : "You pay"} — Stock Tokens are ERC-20 units
        </span>
        <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-background/60 px-3 py-2 focus-within:border-border">
          <input
            type="text"
            inputMode="decimal"
            className="min-w-0 flex-1 bg-transparent text-lg font-medium tabular-nums outline-none"
            placeholder="0.00"
            disabled={requestingQuote}
            value={amount}
            onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
            aria-label={`${isBuy ? "Amount in USDG" : `Amount in ${symbol} Stock Tokens`}`}
          />
          <span className="shrink-0 text-sm text-muted-foreground">{symbol}</span>
        </div>
      </label>

      <div className="flex items-center gap-1.5">
        {[0.25, 0.5, 0.75, 1].map((fraction) => (
          <Button key={fraction} type="button" variant="outline" size="sm" onClick={() => applyFraction(fraction)} disabled={requestingQuote || availableWei === null || payDecimals === null || balances.isError}>
            {fraction === 1 ? "MAX" : `${Math.round(fraction * 100)}%`}
          </Button>
        ))}
      </div>

      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">Available</span>
        <span className="font-mono tabular-nums">
          {availableHuman} {isBuy ? "USDG" : symbol}
        </span>
      </div>

      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">Estimated received</span>
        <span className="font-mono tabular-nums">
          {indicative !== null ? (
            <>
              ≈ {indicative.toLocaleString("en-US", { maximumFractionDigits: 6 })}{" "}
              {isBuy ? (market?.asset.symbol ?? "") : "USDG"}
            </>
          ) : (
            "—"
          )}
        </span>
      </div>

      {dexPrice ? (
        <p className="text-[0.68rem] leading-relaxed text-muted-foreground">
          Market estimate using the selected DEX pair ({formatUsdG(dexPrice)} USDG/token). Not an executable quote — the
          final execution amount is determined when you review the trade.
        </p>
      ) : (
        <p className="text-[0.68rem] leading-relaxed text-muted-foreground">
          Market estimate unavailable (no direct DEX pair). Review trade anyway — an aggregator may find another route.
        </p>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2">
        <div className="min-w-0 text-xs">
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setAdvancedOpen((open) => !open)}
            aria-expanded={advancedOpen}
          >
            Slippage {(effectiveSlippageBps / 100).toFixed(2)}% {advancedOpen ? "▾" : "▸"}
          </button>
          {advancedOpen ? (
            <div className="mt-1.5 flex items-center gap-2">
              <input
                type="number"
                min={0.01}
                max={maxSlippageBps / 100}
                step={0.05}
                disabled={requestingQuote}
                className="w-20 rounded-md border border-border/60 bg-background/60 px-2 py-1 text-xs outline-none"
                value={(effectiveSlippageBps / 100).toFixed(2)}
                onChange={(event) => {
                  const value = Number.parseFloat(event.target.value);
                  setSlippageBps(Number.isFinite(value) ? Math.round(value * 100) : 50);
                }}
                aria-label="Slippage tolerance percent"
              />
              <span className="text-[0.68rem] text-muted-foreground">% (max {maxSlippageBps / 100}%)</span>
            </div>
          ) : null}
        </div>
        <div className="text-[0.68rem] text-muted-foreground">
          Gas: <span className="font-mono">{balances.data?.balances.eth.balanceWei != null ? `${formatEthBalance(balances.data.balances.eth.balanceWei)} ETH` : "Unavailable"}</span>
        </div>
      </div>

      {balances.isError || balances.data?.partial ? <p role="status" className="text-xs text-amber-300">Some balances are unavailable. Any previous amounts retain their original observation time.</p> : null}
      {balances.data?.observedAt ? <p className="text-xs text-muted-foreground">Wallet {balances.data.walletAddress.slice(0, 6)}…{balances.data.walletAddress.slice(-4)} · observed {formatTime(balances.data.observedAt)}</p> : null}
      {disabledReason ? (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          <AlertTriangle className="size-3.5 shrink-0" />
          {disabledReason}
        </div>
      ) : null}

      {quoteError ? (
        <p className="text-xs text-destructive" role="alert">
          {terminalErrorCopy(
            quoteError.code,
            quoteError.status ?? 500,
            quoteError.message ?? "Could not review this trade.",
          )}
        </p>
      ) : null}

      <Button type="button" onClick={() => onReviewTrade(side, amount, effectiveSlippageBps)} disabled={!canReview}>
        {requestingQuote ? <Loader2 className="size-3.5 animate-spin" /> : null}
        Review trade
      </Button>
    </div>
  );
}
