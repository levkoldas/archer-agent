import type { ReactNode } from "react";
import { WalletProviders } from "@/components/wallet-providers";

/**
 * Login supports SIWE through WalletAuthButton, whose Wagmi hooks require the
 * wallet provider during both server rendering and hydration. Keep that
 * provider scoped to this route so two-factor and non-wallet auth pages do not
 * load the Reown/Wagmi client stack.
 */
export default function LoginLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <WalletProviders>{children}</WalletProviders>;
}
