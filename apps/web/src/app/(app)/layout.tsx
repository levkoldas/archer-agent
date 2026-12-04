import { PrivateProviders } from "@/components/private-providers";
import { getUserQueryScope } from "@/lib/page-query-scope";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { WalletProviders } from "@/components/wallet-providers";
import { getPageSession } from "@/lib/page-session";
import "../app-theme.css";

export default async function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  const session = await getPageSession();
  const scope = session?.user ? await getUserQueryScope(session.user.id) : null;
  // Wallet connectivity (Wagmi/AppKit) is scoped to this authenticated group;
  // the root layout only carries React Query + toasts so marketing pages stay
  // free of the wallet stack.
  return (
    <WalletProviders>
      {scope ? <PrivateProviders initialScope={scope}><AppShell authenticated>{children}</AppShell></PrivateProviders> : <AppShell authenticated={false}>{children}</AppShell>}
    </WalletProviders>
  );
}
