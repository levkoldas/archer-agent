"use client";
import { AnalysisLink } from "@/components/token-analysis/analysis-link";

import { useState } from "react";
import { ChevronDown, ChevronUp, Landmark, RefreshCw } from "lucide-react";
import { apiErrorMessage, useQueryKeys, useApiQuery } from "@/lib/api";
import { formatDate } from "@/lib/datetime";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type StockAssetsResponse = {
  tokens: Array<{
    uid: string;
    symbol: string;
    name: string;
    status: string;
    currentMultiplier: string | null;
    pendingMultiplier: string | null;
    pendingMultiplierEffectiveAt: string | null;
    canonicalAddress: string | null;
  }>;
};

type CorporateActionsResponse = {
  corporateActions: Array<{
    id: string;
    symbol: string;
    type: string;
    effectiveAt?: string;
    announcedAt?: string;
  }>;
};

const REGISTRY_PREVIEW_COUNT = 8;
const SYMBOL_TAB_COUNT = 6;

/**
 * Stock Tokens surface (§39.7): dynamic registry, canonical verification,
 * multipliers (current + pending + effective time), corporate actions, and
 * price semantics (RHJ reference value vs DEX Screener execution market).
 */
export function StockTokensView() {
  const queryKeys = useQueryKeys();
  const assets = useApiQuery<StockAssetsResponse>(queryKeys.chainStockTokens, "/api/chain/stock-tokens/assets", {
    staleTime: 15_000,
  });
  const corporateActions = useApiQuery<CorporateActionsResponse>(
    queryKeys.chainCorporateActions,
    "/api/chain/stock-tokens/corporate-actions?pending=1",
    {
      staleTime: 60_000,
    },
  );
  const [symbol, setSymbol] = useState<string | null>(null);
  const [registryExpanded, setRegistryExpanded] = useState(false);

  const tokens = assets.data?.tokens ?? [];
  const visibleTokens = registryExpanded ? tokens : tokens.slice(0, REGISTRY_PREVIEW_COUNT);
  const hiddenTokenCount = Math.max(0, tokens.length - REGISTRY_PREVIEW_COUNT);

  const pending = corporateActions.data?.corporateActions ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Landmark className="size-4" /> Stock Tokens
        </CardTitle>
        <CardDescription>
          Stock Tokens on Robinhood Chain. Contract addresses come from the dynamic onchain registry — look-alikes are
          never treated as canonical. Holdings onchain are separate from any brokerage account.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs
          value={symbol ?? "registry"}
          onValueChange={(value) => setSymbol(value === "registry" ? null : (value as string))}
        >
          <TabsList>
            <TabsTrigger value="registry">Registry</TabsTrigger>
            {tokens.slice(0, SYMBOL_TAB_COUNT).map((token) => (
              <TabsTrigger key={token.uid} value={token.symbol}>
                {token.symbol}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="registry">
            <ul className="space-y-2 text-sm">
              {visibleTokens.map((token) => (
                <li
                  key={token.uid}
                  className="bg-muted/40 flex items-center justify-between gap-2 rounded-lg px-3 py-2"
                >
                  <div>
                    <div className="flex items-center gap-2 font-medium">
                      {token.symbol} <Badge variant="secondary">{token.status}</Badge>
                    </div>
                    <div className="text-muted-foreground text-xs">{token.name}</div>
                  </div>
                  <div className="text-right text-xs">
                    <div>
                      multiplier: {token.currentMultiplier ?? "1"}
                      {token.pendingMultiplier ? (
                        <span className="text-amber-400">
                          {" "}
                          → pending {token.pendingMultiplier}
                          {token.pendingMultiplierEffectiveAt
                            ? ` (${new Date(token.pendingMultiplierEffectiveAt).toLocaleDateString()})`
                            : ""}
                        </span>
                      ) : null}
                    </div>
                    <div className="text-muted-foreground">canonical: {token.canonicalAddress?.slice(0, 10)}…</div>
                    <AnalysisLink address={token.canonicalAddress} />
                  </div>
                </li>
              ))}
            </ul>
            {hiddenTokenCount > 0 ? (
              <div className="mt-3 flex items-center justify-between gap-3">
                <p className="text-muted-foreground text-xs">
                  {registryExpanded
                    ? `Showing all ${tokens.length} tokens`
                    : `Showing ${REGISTRY_PREVIEW_COUNT} of ${tokens.length} tokens`}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setRegistryExpanded((expanded) => !expanded)}
                >
                  {registryExpanded ? (
                    <>
                      Show less <ChevronUp className="size-3.5" />
                    </>
                  ) : (
                    <>
                      Show all {tokens.length} <ChevronDown className="size-3.5" />
                    </>
                  )}
                </Button>
              </div>
            ) : null}
          </TabsContent>
          {assets.data?.tokens.slice(0, 6).map((token) => (
            <TabsContent key={token.uid} value={token.symbol}>
              <StockTokenDetail symbol={token.symbol} />
            </TabsContent>
          ))}
        </Tabs>

        <div className="border-t pt-3">
          <h4 className="mb-2 flex items-center gap-2 text-sm font-medium">
            Pending corporate actions
            <Button size="sm" variant="ghost" onClick={() => void corporateActions.refetch()}>
              <RefreshCw className="size-3.5" />
            </Button>
          </h4>
          {corporateActions.isError && !corporateActions.data ? (
            <p className="text-muted-foreground text-sm" role="alert">
              {apiErrorMessage(corporateActions.error, "Could not load corporate actions.")}
            </p>
          ) : corporateActions.isPending ? (
            <p className="text-muted-foreground text-sm">Loading pending corporate actions…</p>
          ) : pending.length === 0 ? (
            <p className="text-muted-foreground text-sm">No pending corporate actions.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {pending.map((action) => (
                <li key={action.id} className="flex justify-between gap-2">
                  <span>
                    {action.symbol} — {action.type.replaceAll("_", " ")}
                  </span>
                  <span className="text-muted-foreground">
                    {action.effectiveAt ? formatDate(action.effectiveAt) : "TBD"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="text-muted-foreground text-xs">
          Price semantics: Robinhood RHJ supplies the reference value (underlying midpoint × current multiplier);
          DEX Screener supplies selected-pair DEX execution-market data. They are never mixed.
        </p>
      </CardContent>
    </Card>
  );
}

type ChainStockTokenPriceResponse = {
  symbol: string;
  tokenAddress: string;
  reference: {
    source: "robinhood_rhj_rest";
    priceUsd: string | null;
    bidUsd: string | null;
    askUsd: string | null;
    underlyingBidUsd: string | null;
    underlyingAskUsd: string | null;
    underlyingMidUsd: string | null;
    currentMultiplier: string | null;
    health: string;
    sourceGeneratedAt: string | null;
    observedAt: string | null;
  };
  dexMarket: {
    source: "dexscreener";
    status: string;
    pairId: string | null;
    dexId: string | null;
    priceUsd: string | null;
    liquidityUsd: string | null;
    volume24hUsd: string | null;
    change24hPct: string | null;
    observedAt: string | null;
  } | null;
};

function StockTokenDetail({ symbol }: { symbol: string }) {
  const queryKeys = useQueryKeys();
  const price = useApiQuery<ChainStockTokenPriceResponse>(
    queryKeys.chainStockTokenPrice(symbol),
    `/api/chain/stock-tokens/${encodeURIComponent(symbol)}/price`,
    { staleTime: 10_000 },
  );
  return (
    <div className="space-y-2 text-sm">
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">RHJ reference price (midpoint × multiplier)</dt>
          <dd className="font-mono">{price.data?.reference?.priceUsd ? `$${price.data.reference.priceUsd}` : "unavailable"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">RHJ reference health</dt>
          <dd>{price.data?.reference?.health ?? "loading…"}</dd>
        </div>
        {price.data?.reference?.underlyingBidUsd !== null &&
        price.data?.reference?.underlyingBidUsd !== undefined ? (
          <>
            <div>
              <dt className="text-muted-foreground">Underlying bid</dt>
              <dd className="font-mono">${price.data.reference.underlyingBidUsd}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Underlying ask</dt>
              <dd className="font-mono">${price.data.reference.underlyingAskUsd}</dd>
            </div>
          </>
        ) : null}
        <div>
          <dt className="text-muted-foreground">DEX market (DEX Screener)</dt>
          <dd className="font-mono">
            {price.data?.dexMarket?.priceUsd ? `$${price.data.dexMarket.priceUsd}` : "no indexed pair"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">DEX pair</dt>
          <dd>
            {price.data?.dexMarket?.pairId
              ? `${price.data.dexMarket.dexId ?? "dex"} · ${price.data.dexMarket.pairId.slice(0, 12)}…`
              : "—"}
          </dd>
        </div>
      </dl>
    </div>
  );
}
