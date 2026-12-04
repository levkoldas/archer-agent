"use client";
import { signOutPrivateSession } from "@/lib/private-query-lifecycle";

import { useQueryClient } from "@tanstack/react-query";
import { Check, KeyRound, Link2, LogIn, Star, Trash2, WalletCards } from "lucide-react";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useConnection, useConnect, useConnectors, type Connector } from "wagmi";
import { abbreviateWalletAddress } from "@robinhood-agent/auth/wallet";
import { apiErrorMessage, ApiClientError, apiFetch, useQueryKeys, useApiQuery } from "@/lib/api";
import {
  asWalletInteractionError,
  normalizeWalletConnection,
  providerFromConnector,
  signPersonalMessage,
  WalletInteractionError,
} from "@/lib/browser-wallets";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { StepUpModal } from "@/components/step-up-modal";
import { toast } from "sonner";

type WalletRow = {
  address: string;
  primary: boolean;
  chainIds: number[];
  chains: string[];
  createdAt: string | Date;
};

type WalletsResponse = {
  wallets: WalletRow[];
  hasCredential: boolean;
  hasPasskey: boolean;
};

type LinkChallenge = {
  id: string;
  address: string;
  chainId: number;
  message: string;
  expiresAt: string | Date;
};

export function WalletsPanel({ twoFactorEnabled }: { twoFactorEnabled: boolean }) {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const walletsQuery = useApiQuery<WalletsResponse>(queryKeys.wallets, "/api/settings/security/wallets", {
    staleTime: 30_000,
  });
  const account = useConnection();
  const connectors = useConnectors();
  const { mutateAsync: connectWallet } = useConnect();
  const [chooserOpen, setChooserOpen] = useState(false);
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [needsReauthentication, setNeedsReauthentication] = useState(false);
  const pendingSensitiveAction = useRef<(() => Promise<void>) | null>(null);
  const router = useRouter();

  async function refreshWalletChange() {
    const notices = { queryKey: queryKeys.notifications };
    await queryClient.cancelQueries(notices);
    await Promise.all([walletsQuery.refetch(), queryClient.invalidateQueries(notices)]);
  }

  async function executeSensitive(action: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    setNeedsReauthentication(false);
    try {
      await action();
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 403) {
        pendingSensitiveAction.current = action;
        if (twoFactorEnabled) setStepUpOpen(true);
        else setNeedsReauthentication(true);
        return;
      }
      if (error instanceof WalletInteractionError) {
        setMessage(error.message);
        return;
      }
      setMessage(apiErrorMessage(error, "Unable to update your wallets. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function retryAfterStepUp() {
    const action = pendingSensitiveAction.current;
    pendingSensitiveAction.current = null;
    if (!action) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setMessage(
        error instanceof WalletInteractionError
          ? error.message
          : apiErrorMessage(error, "Unable to update your wallets. Try again."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function link(connector: Connector) {
    setChooserOpen(false);
    await executeSensitive(async () => {
      let connection: { address: string; chainId: number };
      try {
        connection =
          account.isConnected &&
          account.connector?.uid === connector.uid &&
          account.address &&
          account.chainId !== undefined
            ? normalizeWalletConnection(account.address, account.chainId)
            : await connectWallet({ connector }).then((result) =>
                normalizeWalletConnection(result.accounts[0], result.chainId),
              );
      } catch (error) {
        throw asWalletInteractionError(error, "Unable to connect to this wallet. Open it and try again.");
      }
      const provider = await providerFromConnector(connector);
      const { address, chainId } = connection;
      const challenge = await apiFetch<LinkChallenge>("/api/settings/security/wallets/link-challenge", {
        method: "POST",
        body: JSON.stringify({ address, chainId }),
      });
      const signature = await signPersonalMessage(provider, challenge.address, challenge.message);
      await apiFetch<{ linked: boolean }>("/api/settings/security/wallets/link-verify", {
        method: "POST",
        body: JSON.stringify({ challengeId: challenge.id, signature }),
      });
      await refreshWalletChange();
      toast.success("Wallet linked");
    });
  }

  function beginLink() {
    setMessage(undefined);
    if (connectors.length === 1 && connectors[0]) {
      void link(connectors[0]);
      return;
    }
    if (connectors.length > 1) {
      setChooserOpen(true);
      return;
    }
    setMessage("No browser wallet was detected. In Robinhood Wallet, open this site from Wallet → Web3 and try again.");
  }

  async function setPrimary(address: string) {
    await executeSensitive(async () => {
      await apiFetch(`/api/settings/security/wallets/${encodeURIComponent(address)}`, { method: "PATCH" });
      await walletsQuery.refetch();
      toast.success("Primary wallet updated");
    });
  }

  async function unlink(address: string) {
    if (!window.confirm(`Unlink ${abbreviateWalletAddress(address)} from this account?`)) return;
    await executeSensitive(async () => {
      await apiFetch(`/api/settings/security/wallets/${encodeURIComponent(address)}`, { method: "DELETE" });
      await refreshWalletChange();
      toast.success("Wallet unlinked", { description: "Other signed-in devices were revoked for security." });
    });
  }

  async function reauthenticate() {
    setBusy(true);
    try {
      await signOutPrivateSession();
      router.push("/login?next=%2Fsettings");
    } catch {
      setMessage("Could not sign out. Try again before changing your linked wallets.");
    } finally {
      setBusy(false);
    }
  }

  const data = walletsQuery.data;
  const wallets = data?.wallets ?? [];

  return (
    <>
      <Card id="wallet-sign-in">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <WalletCards className="size-4" />
            Wallet sign-in
          </CardTitle>
          <CardDescription>
            Link multiple EVM wallets to this account and use any linked wallet to sign in. Your primary linked address
            is also available to Agent for onchain reads, quotes and proposals. Linking never authorizes a transaction:
            external-wallet actions still require your signature, and Robinhood brokerage access remains separate.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {message && <p className="text-destructive text-sm">{message}</p>}
          {needsReauthentication && (
            <div className="compact-surface-row flex flex-col gap-3 p-3.5 text-sm sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium">Recent authentication required</p>
                <p className="text-muted-foreground text-xs">
                  Sign in again before changing durable account sign-in methods.
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void reauthenticate()} disabled={busy}>
                <LogIn className="size-4" />
                Sign in again
              </Button>
            </div>
          )}

          <div className="space-y-2">
            {wallets.map((wallet) => (
              <div key={wallet.address} className="wallet-settings-row">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{abbreviateWalletAddress(wallet.address)}</span>
                    {wallet.primary && (
                      <span className="wallet-primary-badge">
                        <Check aria-hidden size={11} />
                        Primary
                      </span>
                    )}
                  </div>
                  <p className="text-muted-foreground mt-1 text-xs">
                    {wallet.chains.length > 0 ? wallet.chains.join(" · ") : "EVM wallet"}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {!wallet.primary && (
                    <Button variant="ghost" size="sm" onClick={() => void setPrimary(wallet.address)} disabled={busy}>
                      <Star className="size-4" />
                      Make primary
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void unlink(wallet.address)}
                    disabled={busy}
                    aria-label={`Unlink ${abbreviateWalletAddress(wallet.address)}`}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>
            ))}
            {!walletsQuery.isPending && wallets.length === 0 && (
              <div className="wallet-empty-state">
                <KeyRound aria-hidden size={18} />
                <div>
                  <p className="text-sm font-medium">No wallet linked yet</p>
                  <p className="text-muted-foreground text-xs">
                    Link one without replacing your existing sign-in methods.
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={beginLink} disabled={busy}>
              <Link2 className="size-4" />
              {busy ? "Waiting…" : "Link wallet"}
            </Button>
            <span className="text-muted-foreground text-xs">
              Linking now uses the same live wallet connection as transaction approval. Robinhood Wallet, MetaMask,
              Coinbase Wallet and other configured EVM connectors are supported.
            </span>
          </div>

          {data && (
            <p className="text-muted-foreground text-xs">
              Other sign-in methods: {data.hasCredential ? "email/password" : "no password"}
              {data.hasPasskey ? " · passkey registered" : ""}.
            </p>
          )}
        </CardContent>
      </Card>

      <Dialog open={chooserOpen} onOpenChange={setChooserOpen}>
        <DialogPopup className="max-w-sm p-6">
          <DialogTitle>Choose a wallet</DialogTitle>
          <DialogDescription>Select the wallet you want to link to this account.</DialogDescription>
          <div className="wallet-chooser-list">
            {connectors.map((connector) => (
              <button key={connector.uid} type="button" onClick={() => void link(connector)}>
                <WalletCards aria-hidden size={18} />
                <span>{connector.name}</span>
              </button>
            ))}
          </div>
        </DialogPopup>
      </Dialog>

      <StepUpModal open={stepUpOpen} onOpenChange={setStepUpOpen} onVerified={() => void retryAfterStepUp()} />
    </>
  );
}
