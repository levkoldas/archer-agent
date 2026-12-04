"use client";
import { AnalysisLink } from "@/components/token-analysis/analysis-link";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { useConnection } from "wagmi";
import { Search, X } from "lucide-react";
import { ApiClientError, apiFetch, apiErrorMessage, useQueryKeys, useApiQuery } from "@/lib/api";
import { shortAddress } from "@/hooks/use-chain-action-controller";
import type {
  TerminalFirmQuoteResponse,
  TerminalMarketResponse,
  TerminalSide,
  TerminalUniverseToken,
} from "@/lib/terminal";
import { TerminalMarketList } from "./terminal-market-list";
import { TerminalAssetHeader } from "./terminal-asset-header";
import { TerminalChart } from "./terminal-chart";
import { TerminalTradeTicket } from "./terminal-trade-ticket";
import { TerminalTradeReview } from "./terminal-trade-review";
import { TerminalActivity } from "./terminal-activity";
import { TerminalMarketHealth } from "./terminal-market-health";
import { TerminalErrorState, TerminalLoadingState } from "./terminal-empty-state";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerCloseButton,
} from "@/components/ui/drawer";

/**
 * In-App Stock Token Trading Terminal workspace (§18-§28, §40, §74).
 * Wide desktop: market rail | chart | trade ticket/review, activity below.
 * Narrower layouts: stacked with a dedicated market picker sheet. Two-level
 * quoting — the ticket uses local market estimates; firm provider quotes happen
 * only on Review trade, then freeze in the review panel with a countdown.
 */
export function TradingTerminalWorkspace() {
  const searchParams = useSearchParams();
  const asset = searchParams.get("asset");
  const token = searchParams.get("token");
  const symbol = searchParams.get("symbol");
  const selectedKey = asset || (token ? `token:${token}` : symbol ? `symbol:${symbol}` : null);
  return <TerminalMarketWorkspace key={selectedKey} selectedKey={selectedKey} />;
}

function TerminalMarketWorkspace({ selectedKey }: { selectedKey: string | null }) {
  const queryKeys = useQueryKeys();
  const [side, setSide] = useState<TerminalSide>("buy");
  const [pickerOpen, setPickerOpen] = useState(false);
  // Respect document.visibilityState: stop high-frequency polling when the
  // page is hidden (§67).
  const [pageVisible, setPageVisible] = useState(true);
  useEffect(() => {
    const onVisibility = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Firm quote lifecycle.
  const quoteRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {
    quoteRequest.current?.abort();
    quoteRequest.current = null;
  }, []);
  const [firmReview, setFirmReview] = useState<{ quote: TerminalFirmQuoteResponse; desktop: boolean } | null>(null);
  const isDesktop = useMediaQuery("(min-width: 1280px)");
  const [lastParams, setLastParams] = useState<{ side: TerminalSide; amount: string; slippageBps: number } | null>(
    null,
  );
  const [requestingQuote, setRequestingQuote] = useState(false);
  const [quoteError, setQuoteError] = useState<{ code?: string; status?: number; message?: string } | null>(null);
  const [activityKey, setActivityKey] = useState(0);

  const market = useApiQuery<TerminalMarketResponse>(
    queryKeys.terminalMarket(selectedKey ?? "none"),
    `/api/terminal/markets/${encodeURIComponent(selectedKey ?? "none")}`,
    { staleTime: 5_000, refetchInterval: pageVisible ? 5_000 : false, enabled: Boolean(selectedKey) },
  );

  // The market route resolves uid / symbol: / token: lookups server-side
  // (§19); the canonical uid comes back in the response for quote requests.
  const canonicalUid = market.data?.asset.uid ?? null;
  const assetUid =
    canonicalUid ??
    (selectedKey && !selectedKey.startsWith("symbol:") && !selectedKey.startsWith("token:") ? selectedKey : null);

  const capability = market.data?.capability;
  const boundWallet = market.data?.wallet?.boundAddress ?? null;
  const marketSymbol =
    market.data?.asset.symbol ??
    (selectedKey?.startsWith("symbol:") ? selectedKey.slice("symbol:".length) : (selectedKey ?? ""));
  // Feature gates are removed: the only reasons trading is disabled are the
  // authoritative stock_token_acquisition eligibility (BUY), market-level
  // conditions (halt / inactive), or a future sell-only policy.
  const tradingDisabledReason = useMemo(() => {
    if (!selectedKey) return "Select a Stock Token before reviewing a trade.";
    if (!market.data) return "Market data must load before reviewing a trade.";
    if (!capability) return "Trading eligibility is unavailable for this market.";
    if (!market.data.wallet.boundAddress) {
      return "Connect the linked execution wallet in Settings before trading.";
    }
    if (capability.status === "restricted") {
      return "Stock Token trading is not available for your account.";
    }
    if (capability.status === "unverified" && side === "buy") {
      return "Your eligibility for Stock Token trading is not verified yet.";
    }
    if (capability.status === "terms_required") {
      return "Accept the Stock Token terms before trading.";
    }
    if (capability.status === "sell_only" && side === "buy") {
      return "Only selling is available for this account.";
    }
    if (market.data.asset.status !== "active") {
      return "This Stock Token is inactive and cannot be traded.";
    }
    if (market.data.health.rhj === "halted") {
      return "Robinhood currently reports a trading halt for this Stock Token. New trades are unavailable.";
    }
    return null;
  }, [capability, side, market.data, selectedKey]);

  function selectToken(token: TerminalUniverseToken) {
    closeReview();
    setPickerOpen(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("token");
    if (token.uid) {
      url.searchParams.set("asset", token.uid);
      url.searchParams.delete("symbol");
    } else {
      url.searchParams.delete("asset");
      url.searchParams.set("symbol", token.symbol);
    }
    window.history.replaceState(null, "", url);
  }

  const reviewTrade = useCallback(
    async (sideValue: TerminalSide, amount: string, slippageBps: number, priorFlowId?: string | null) => {
      if (!assetUid || quoteRequest.current) return;
      const request = new AbortController();
      quoteRequest.current = request;
      setRequestingQuote(true);
      setQuoteError(null);
      setLastParams({ side: sideValue, amount, slippageBps });
      try {
        const response = await apiFetch<TerminalFirmQuoteResponse>("/api/terminal/quote", {
          method: "POST",
          signal: request.signal,
          body: JSON.stringify({
            assetUid,
            side: sideValue,
            inputAmount: amount,
            slippageBps,
            ...(priorFlowId ? { flowId: priorFlowId } : {}),
          }),
        });
        if (!request.signal.aborted) setFirmReview({ quote: response, desktop: isDesktop });
      } catch (error) {
        if (request.signal.aborted) return;
        setQuoteError({
          ...(error instanceof ApiClientError ? { code: error.code, status: error.status } : {}),
          message: apiErrorMessage(error, "Could not review this trade."),
        });
      } finally {
        if (quoteRequest.current === request) {
          quoteRequest.current = null;
          setRequestingQuote(false);
        }
      }
    },
    [assetUid, isDesktop],
  );

  // Refresh continues the same customer flow (§37): the current quote's flowId
  // is captured BEFORE the review is closed so a re-quote after an approval
  // or expiry groups into the same Terminal activity flow.
  const refreshQuote = useCallback(
    (priorFlowId?: string | null) => {
      if (!lastParams || !assetUid) return;
      void reviewTrade(lastParams.side, lastParams.amount, lastParams.slippageBps, priorFlowId);
    },
    [lastParams, assetUid, reviewTrade],
  );

  function closeReview() {
    quoteRequest.current?.abort();
    quoteRequest.current = null;
    setRequestingQuote(false);
    setFirmReview(null);
    setQuoteError(null);
  }

  function handleTradeFinalized() {
    setActivityKey((key) => key + 1);
    closeReview();
  }

  // Keep the in-flight review mounted when resizing across the drawer breakpoint.
  const review = firmReview ? (
    <TerminalTradeReview
      key={firmReview.quote.quoteHandle}
      quote={firmReview.quote}
      slippageBps={lastParams?.slippageBps ?? 50}
      onRefresh={() => {
        closeReview();
        refreshQuote(firmReview.quote.flowId);
      }}
      onBack={closeReview}
      onTradeFinalized={handleTradeFinalized}
    />
  ) : null;
  const { address: connectedWallet } = useConnection();
  const walletMismatch = Boolean(
    boundWallet && connectedWallet && connectedWallet.toLowerCase() !== boundWallet.toLowerCase(),
  );

  return (
    <div className="terminal-workspace">
      <AnalysisLink address={market.data?.asset.tokenAddress} />
      {walletMismatch ? (
        <div
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-300"
          role="alert"
        >
          <p className="font-medium">Wallet mismatch</p>
          <p className="mt-0.5 text-muted-foreground">
            Expected: {shortAddress(boundWallet ?? "")} · Connected: {shortAddress(connectedWallet ?? "")}. Switch to
            the expected wallet in your extension before reviewing a trade.
          </p>
        </div>
      ) : null}
      {!isDesktop ? (
        <div className="mb-2 flex items-center gap-2">
          <ButtonOpenPicker symbol={marketSymbol || "Pick a Stock Token"} onClick={() => setPickerOpen(true)} />
        </div>
      ) : null}

      <div className="terminal-layout">
        {isDesktop ? (
          <aside className="terminal-rail" aria-label="Stock Token markets">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Markets</span>
            </div>
            <TerminalMarketList selectedUid={assetUid} onSelect={selectToken} variant="rail" />
          </aside>
        ) : null}

        <main className="terminal-center">
          {selectedKey && market.isPending && !market.data ? (
            <TerminalLoadingState label="Loading market…" />
          ) : selectedKey && market.isError && !market.data ? (
            <TerminalErrorState error={market.error} />
          ) : (
            <>
              <TerminalAssetHeader
                market={market.data}
                {...(!isDesktop ? { onBack: () => setPickerOpen(true) } : {})}
              />
              {market.data ? (
                <div className="mt-2">
                  <TerminalMarketHealth health={market.data.health} dex={market.data.dex} />
                </div>
              ) : null}
              <div className="mt-3">
                {selectedKey ? (
                  <TerminalChart
                    key={
                      market.data?.dex?.chart?.embedUrl ??
                      market.data?.dex?.embedUrl ??
                      `${assetUid ?? selectedKey}:no-dex-chart`
                    }
                    symbol={marketSymbol || "STOCK"}
                    dex={market.data?.dex}
                  />
                ) : null}
              </div>
            </>
          )}
        </main>

        <aside className="terminal-ticket" aria-label="Trade ticket">
          {firmReview?.desktop ? review : (
            <TerminalTradeTicket
              assetUid={assetUid ?? ""}
              market={market.data}
              side={side}
              onSideChange={setSide}
              onReviewTrade={(sideValue, amount, slippageBps) => void reviewTrade(sideValue, amount, slippageBps)}
              requestingQuote={requestingQuote}
              quoteError={quoteError}
              disabledReason={tradingDisabledReason}
            />
          )}
        </aside>
      </div>

      <section className="terminal-activity" aria-label="Terminal activity">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Activity</h3>
        </div>
        <TerminalActivity refreshKey={activityKey} />
      </section>

      {firmReview && !firmReview.desktop ? (
        <Drawer
          open={true}
          onOpenChange={(open) => {
            if (!open) closeReview();
          }}
        >
          <DrawerContent className="workspace-theme-portal sm:inset-x-auto sm:top-0 sm:right-0 sm:bottom-0 sm:max-w-md sm:rounded-t-none sm:rounded-l-xl">
            <DrawerHeader>
              <DrawerTitle>Review trade</DrawerTitle>
              <DrawerDescription>
                The firm quote is frozen here. Sign in your wallet only after reviewing the exact amounts.
              </DrawerDescription>
            </DrawerHeader>
            <div className="flex-1 overflow-y-auto px-4 pb-6">{review}</div>
          </DrawerContent>
        </Drawer>
      ) : null}

      {!isDesktop ? (
        <Drawer open={pickerOpen} onOpenChange={setPickerOpen}>
          <DrawerContent className="workspace-theme-portal h-[min(88dvh,52rem)] overflow-hidden sm:inset-x-4 sm:bottom-4 sm:rounded-2xl">
            <DrawerCloseButton className="absolute top-3 right-3 sm:top-4 sm:right-4" aria-label="Close market picker">
              <X className="size-4" />
            </DrawerCloseButton>
            <DrawerHeader className="shrink-0 border-b border-border/45 p-4 pr-14 sm:p-5 sm:pr-14">
              <DrawerTitle>Stock Tokens</DrawerTitle>
              <DrawerDescription>
                Select a Robinhood Stock Token to trade. Search matches name, symbol, RHJ UID or contract.
              </DrawerDescription>
            </DrawerHeader>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4 sm:p-5">
              <TerminalMarketList selectedUid={assetUid} onSelect={selectToken} variant="picker" />
            </div>
          </DrawerContent>
        </Drawer>
      ) : null}
    </div>
  );
}

function ButtonOpenPicker({ symbol, onClick }: { symbol: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="flex w-full items-center gap-3 rounded-xl border border-border/60 bg-card/55 px-3 py-2.5 text-left transition-colors hover:border-border hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25"
      onClick={onClick}
      aria-label={`Choose Stock Token market. Current market: ${symbol}`}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary/70">
        <Search className="size-4 text-muted-foreground" aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="block text-[0.62rem] font-medium tracking-wide text-muted-foreground uppercase">Market</span>
        <span className="block truncate text-sm font-semibold">{symbol}</span>
      </span>
      <span className="ml-auto shrink-0 text-xs font-medium text-muted-foreground">Search markets</span>
    </button>
  );
}

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
