"use client";

import type { ReactNode } from "react";
import { createAppKit } from "@reown/appkit/react";
import { arbitrum, base, mainnet, optimism, polygon, robinhood } from "viem/chains";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { createConfig, http, injected, WagmiProvider } from "wagmi";

/**
 * Wagmi and Reown are scoped to the authenticated app and wallet sign-in.
 * Without a project ID, only injected wallets are enabled.
 * Robinhood Chain uses the deployment's RPC gateway, not viem's public RPC.
 */
const projectId = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID;
const rpcPath = "/api/chain/rpc";
const clientRpcUrl = process.env.NEXT_PUBLIC_ROBINHOOD_CHAIN_RPC_URL ||
  (typeof window === "undefined" ? rpcPath : new URL(rpcPath, window.location.origin).toString());
const robinhoodNetwork = { ...robinhood, rpcUrls: { default: { http: [clientRpcUrl] } } };
const wagmiNetworks = [robinhoodNetwork, mainnet, optimism, polygon, base, arbitrum] as const;
const robinhoodTransport = http(clientRpcUrl, { retryCount: 1 });

function createWalletConfig() {
  if (projectId) {
    const adapter = new WagmiAdapter({
      networks: [...wagmiNetworks],
      projectId,
      ssr: true,
      transports: { [robinhoodNetwork.id]: robinhoodTransport },
    });
    if (typeof window !== "undefined") {
      createAppKit({
        // WagmiAdapter's constructor sets both fields; its base declaration also models uninitialized adapters.
        adapters: [adapter as WagmiAdapter & { namespace: "eip155"; adapterType: string }],
        networks: [...wagmiNetworks],
        defaultNetwork: robinhoodNetwork,
        projectId,
        features: {
          analytics: false,
          email: false,
          socials: false,
          swaps: false,
          onramp: false,
        },
        themeMode: "dark",
        themeVariables: {
          "--w3m-accent": "#37d67a",
        },
      });
    }
    return adapter.wagmiConfig;
  }

  return createConfig({
    chains: wagmiNetworks,
    connectors: [injected()],
    transports: {
      [robinhoodNetwork.id]: robinhoodTransport,
      [mainnet.id]: http(undefined, { retryCount: 1 }),
      [optimism.id]: http(undefined, { retryCount: 1 }),
      [polygon.id]: http(undefined, { retryCount: 1 }),
      [base.id]: http(undefined, { retryCount: 1 }),
      [arbitrum.id]: http(undefined, { retryCount: 1 }),
    },
    ssr: true,
  });
}

// Use one config per runtime for both routes, without initializing SDK state during render.
const config = createWalletConfig();

export function WalletProviders({ children }: { children: ReactNode }) {
  return <WagmiProvider config={config}>{children}</WagmiProvider>;
}
