"use client";

import { useState } from "react";
import { formatUnits } from "viem";
import { useConnection, useBalance, useChainId, useConnect, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { robinhood } from "viem/chains";
import { abbreviateWalletAddress } from "@robinhood-agent/auth/wallet";
import { WalletCards, Power, Plus, ExternalLink, Loader2, MessageSquareText } from "lucide-react";
import { apiFetch, useQueryKeys, useApiQuery } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { asWalletInteractionError, providerFromConnector, requestWalletPopupTest } from "@/lib/browser-wallets";

type ChainStatusResponse = {
  chainId: number;
  ok: boolean;
  sequencerHealth: { ok: boolean };
  l2BlockNumber?: string;
  checkedAt: string;
};

type LinkedWalletsResponse = {
  wallets: Array<{ address: string; primary: boolean }>;
};

/**
 * Onchain account panel (§39.3): wallet address, network, ETH balance,
 * execution mode, EOA/smart account, batch support, gas-sponsorship status,
 * and delegated session availability. Connects through Wagmi/Reown AppKit.
 */
export function OnchainAccountPanel() {
  const queryKeys = useQueryKeys();
  const { address, connector, isConnected } = useConnection();
  const connectors = useConnectors();
  const { mutateAsync: connectWallet, isPending: connectBusy } = useConnect();
  const { mutate: disconnectWallet } = useDisconnect();
  const chainId = useChainId();
  const { mutateAsync: switchWalletChain } = useSwitchChain();
  const targetChain = robinhood;
  const { data: balance } = useBalance({ address, chainId: targetChain.id });

  const statusQuery = useApiQuery<ChainStatusResponse>(queryKeys.chainStatus, "/api/chain/status", {
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const linkedWalletsQuery = useApiQuery<LinkedWalletsResponse>(queryKeys.wallets, "/api/settings/security/wallets", {
    staleTime: 30_000,
  });
  const [error, setError] = useState<string>();
  const [testBusy, setTestBusy] = useState(false);
  const [testMessage, setTestMessage] = useState<string>();

  async function connect(connectorToUse: (typeof connectors)[number]) {
    setError(undefined);
    try {
      await connectWallet({ connector: connectorToUse });
    } catch (connectError) {
      setError(asWalletInteractionError(connectError, "Unable to connect the wallet.").message);
    }
  }

  async function testWalletPopup() {
    if (!address || !connector) {
      setTestMessage("Connect a wallet before testing its approval popup.");
      return;
    }
    setTestBusy(true);
    setTestMessage(undefined);
    try {
      const provider = await providerFromConnector(connector);
      const result = await requestWalletPopupTest(provider, address);
      setTestMessage(
        `Wallet approval confirmed at ${new Date(result.approvedAt).toLocaleTimeString()}. The test signature was verified locally and discarded.`,
      );
    } catch (testError) {
      setTestMessage(asWalletInteractionError(testError, "The wallet popup test could not be completed.").message);
    } finally {
      setTestBusy(false);
    }
  }

  async function switchToRobinhoodChain() {
    setError(undefined);
    try {
      await switchWalletChain({ chainId: targetChain.id });
    } catch (switchError) {
      setError(asWalletInteractionError(switchError, `Unable to switch to ${targetChain.name}.`).message);
    }
  }

  const linkedWallets = linkedWalletsQuery.data?.wallets ?? [];
  const primaryLinkedWallet = linkedWallets.find((wallet) => wallet.primary) ?? linkedWallets[0];
  const connectedWalletIsLinked = Boolean(
    address && linkedWallets.some((wallet) => wallet.address.toLowerCase() === address.toLowerCase()),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <WalletCards className="size-4" /> Robinhood Chain wallet
        </CardTitle>
        <CardDescription>Onchain execution plane — independent of your Robinhood brokerage connection.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!isConnected ? (
          <div className="space-y-2">
            <p className="text-muted-foreground text-sm">
              Connect a wallet to transact on {targetChain.name} ({targetChain.id}). Signing in with a wallet does not
              authorize transactions.
            </p>
            <div className="flex flex-wrap gap-2">
              {connectors.map((connector) => (
                <Button
                  key={connector.uid}
                  size="sm"
                  variant="outline"
                  onClick={() => void connect(connector)}
                  disabled={connectBusy}
                >
                  {connectBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}{" "}
                  {connector.name}
                </Button>
              ))}
            </div>
            {error ? <p className="text-destructive text-sm">{error}</p> : null}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm">{abbreviateWalletAddress(address ?? "")}</span>
                <Badge variant={chainId === targetChain.id ? "default" : "secondary"}>
                  {chainId === targetChain.id ? targetChain.name : `chain ${chainId}`}
                </Badge>
                <Badge variant={connectedWalletIsLinked ? "default" : "secondary"}>
                  {connectedWalletIsLinked ? "Available to Agent" : "Browser only"}
                </Badge>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setTestMessage(undefined);
                  disconnectWallet();
                }}
              >
                <Power className="size-3.5" /> Disconnect
              </Button>
            </div>
            {chainId !== targetChain.id ? (
              <Button size="sm" variant="outline" onClick={() => void switchToRobinhoodChain()}>
                <ExternalLink className="size-3.5" /> Add / switch to {targetChain.name}
              </Button>
            ) : null}
            {!linkedWalletsQuery.isPending && !connectedWalletIsLinked ? (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                <p className="font-medium text-amber-200">Link this address to use it in Agent chat</p>
                <p className="text-muted-foreground mt-1 text-xs">
                  Browser connection alone is not an account-level proof of wallet ownership. Link the wallet below,
                  then Archer can use its address for balances, quotes and onchain proposals. Every transaction still
                  requires your wallet signature.
                </p>
                <Button
                  className="mt-2"
                  size="sm"
                  variant="outline"
                  onClick={() => document.getElementById("wallet-sign-in")?.scrollIntoView({ behavior: "smooth" })}
                >
                  Link for Agent access
                </Button>
              </div>
            ) : connectedWalletIsLinked ? (
              <p className="text-muted-foreground text-xs">
                {primaryLinkedWallet?.address.toLowerCase() === address?.toLowerCase()
                  ? "This is your primary linked wallet. Agent can read it and prepare actions; you still sign every external-wallet transaction."
                  : `Agent uses your primary linked wallet ${abbreviateWalletAddress(primaryLinkedWallet?.address ?? "")} by default. Make this wallet primary below to use it instead.`}
              </p>
            ) : null}
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <div>
                <dt className="text-muted-foreground">ETH balance</dt>
                <dd className="font-mono">
                  {balance ? formatUnits(balance.value, balance.decimals).slice(0, 10) : "—"} ETH
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Execution mode</dt>
                <dd>External wallet (sign per action)</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Account type</dt>
                <dd>EOA</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Gas sponsorship</dt>
                <dd className="text-muted-foreground">Not assumed for external wallets</dd>
              </div>
            </dl>
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h4 className="flex items-center gap-1.5 text-sm font-medium">
                    <MessageSquareText className="size-3.5" /> Wallet popup test
                  </h4>
                  <p className="text-muted-foreground mt-1 text-xs">
                    Opens a scoped personal-sign request, verifies it locally, then discards it. No transaction, gas,
                    allowance or server submission is involved.
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => void testWalletPopup()} disabled={testBusy}>
                  {testBusy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <MessageSquareText className="size-3.5" />
                  )}
                  {testBusy ? "Waiting for wallet…" : "Test wallet popup"}
                </Button>
              </div>
              {testMessage ? (
                <p className="mt-2 text-xs" role="status">
                  {testMessage}
                </p>
              ) : null}
            </div>
            <div>
              <h4 className="mb-1 text-sm font-medium">Delegated sessions</h4>
              <p className="text-muted-foreground text-sm">Delegated wallet execution is unavailable.</p>
            </div>
            {error ? <p className="text-destructive text-sm">{error}</p> : null}
          </div>
        )}

        <div className="text-muted-foreground border-t pt-3 text-xs">
          Chain status:{" "}
          {statusQuery.data
            ? `${statusQuery.data.chainId} · sequencer ${statusQuery.data.sequencerHealth.ok ? "healthy" : "degraded"} · L2 block ${statusQuery.data.l2BlockNumber ?? "—"}`
            : statusQuery.isError
              ? "unavailable"
              : "loading…"}
        </div>
      </CardContent>
    </Card>
  );
}

export { apiFetch };
