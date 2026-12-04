"use client";

import { Briefcase, WalletCards } from "lucide-react";
import { PortfolioDashboard } from "@/components/portfolio-dashboard";
import { OnchainAccountPanel } from "@/components/chain/onchain-account-panel";
import { StockTokensView } from "@/components/chain/stock-tokens-view";
import { ChainActivity } from "@/components/chain/chain-activity";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * Portfolio organization (§39.4): explicit Brokerage / Onchain tabs. Brokerage
 * holdings and onchain holdings are never combined into an unlabeled total.
 */
export function PortfolioTabs() {
  return (
    <Tabs defaultValue="onchain">
      <TabsList>
        <TabsTrigger value="brokerage">
          <Briefcase className="mr-1.5 size-3.5" /> Brokerage
        </TabsTrigger>
        <TabsTrigger value="onchain">
          <WalletCards className="mr-1.5 size-3.5" /> Onchain
        </TabsTrigger>
      </TabsList>
      <TabsContent value="brokerage">
        <PortfolioDashboard />
      </TabsContent>
      <TabsContent value="onchain">
        <div className="space-y-4">
          <OnchainAccountPanel />
          <StockTokensView />
          <ChainActivity />
        </div>
      </TabsContent>
    </Tabs>
  );
}
