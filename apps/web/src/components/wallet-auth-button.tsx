"use client";

import { WalletCards } from "lucide-react";
import { useState } from "react";
import { useConnection, useConnect, useConnectors, type Connector } from "wagmi";
import { buildSiweMessage } from "@robinhood-agent/auth/wallet";
import { authClient, rememberAuthReturnTo } from "@robinhood-agent/auth/client";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import {
  asWalletInteractionError,
  normalizeWalletConnection,
  providerFromConnector,
  signPersonalMessage,
} from "@/lib/browser-wallets";

export function WalletAuthButton({ callbackURL }: { callbackURL: string }) {
  const account = useConnection();
  const connectors = useConnectors();
  const { mutateAsync: connectWallet } = useConnect();
  const [chooserOpen, setChooserOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function authenticate(connector: Connector) {
    setBusy(true);
    setMessage(undefined);
    setChooserOpen(false);
    try {
      rememberAuthReturnTo(callbackURL);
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
      const nonceResult = await authClient.siwe.nonce();
      const nonce = nonceResult.data?.nonce;
      if (nonceResult.error || !nonce) throw new Error("Unable to start wallet sign-in");

      const now = new Date();
      const messageText = buildSiweMessage({
        domain: window.location.host,
        address,
        uri: `${window.location.origin}/agent`,
        chainId,
        nonce,
        issuedAt: now.toISOString(),
        expirationTime: new Date(now.getTime() + 5 * 60 * 1000).toISOString(),
        appName: "Archer Agent",
        purpose: "signin",
        resource: `${window.location.origin}/agent`,
      });
      const signature = await signPersonalMessage(provider, address, messageText);
      const result = await authClient.siwe.verify({
        message: messageText,
        signature,
      });
      if (result.error) throw new Error("Wallet sign-in failed");
      window.location.assign(callbackURL);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign in with this wallet. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function begin() {
    setMessage(undefined);
    if (connectors.length === 1 && connectors[0]) {
      void authenticate(connectors[0]);
      return;
    }
    if (connectors.length > 1) {
      setChooserOpen(true);
      return;
    }
    setMessage(
      "No browser wallet was detected. For Robinhood Wallet, open this site from Wallet → Web3 and try again.",
    );
  }

  return (
    <>
      <div className="wallet-auth-section">
        <div className="auth-divider">
          <span>or</span>
        </div>
        <button className="wallet-auth-button" type="button" onClick={begin} disabled={busy}>
          <WalletCards aria-hidden size={18} />
          {busy ? "Waiting for wallet…" : "Continue with wallet"}
        </button>
        <p className="auth-note">
          Supports configured EVM wallets such as Robinhood Wallet, MetaMask and Coinbase Wallet. This live connection
          can also be used later for transaction approval, but this signature only signs you into Archer Agent—it never
          connects your brokerage account or authorizes a trade.
        </p>
        {message && <p className="inline-notice">{message}</p>}
      </div>

      <Dialog open={chooserOpen} onOpenChange={setChooserOpen}>
        <DialogPopup className="max-w-sm p-6">
          <DialogTitle>Choose a wallet</DialogTitle>
          <DialogDescription>Select which browser wallet you want to use to sign in.</DialogDescription>
          <div className="wallet-chooser-list">
            {connectors.map((connector) => (
              <button key={connector.uid} type="button" onClick={() => void authenticate(connector)}>
                <WalletCards aria-hidden size={18} />
                <span>{connector.name}</span>
              </button>
            ))}
          </div>
        </DialogPopup>
      </Dialog>
    </>
  );
}
