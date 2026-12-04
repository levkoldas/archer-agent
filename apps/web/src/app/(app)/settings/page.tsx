import { Suspense } from "react";
import Link from "next/link";
import { Cable } from "lucide-react";
import { abbreviateWalletAddress } from "@robinhood-agent/auth/wallet";
import { AccountPanel, type Profile } from "@/components/account-panel";
import { AllowancesView } from "@/components/chain/allowances-view";
import { ChainPolicyCard } from "@/components/chain/chain-policy-card";
import { OnchainAccountPanel } from "@/components/chain/onchain-account-panel";
import { SessionsView } from "@/components/chain/sessions-view";
import { StockTokensView } from "@/components/chain/stock-tokens-view";
import { CredentialPanel } from "@/components/credential-panel";
import { NotificationsView } from "@/components/notifications-view";
import { PasskeysPanel } from "@/components/passkeys-panel";
import { SecuritySessions } from "@/components/security-sessions";
import { SectionPage } from "@/components/section-page";
import { TradingPolicyCard } from "@/components/trading-policy-card";
import { TwoFactorPanel } from "@/components/two-factor-panel";
import { WalletsPanel } from "@/components/wallets-panel";
import { requirePageSession } from "@/lib/page-session";
import { userAuthenticationMethods } from "@/lib/wallet-security";

export default function SettingsPage() {
  return (
    <SectionPage
      eyebrow="Account controls"
      title="Settings"
      description="Manage trading controls, Robinhood Chain wallet and controls, sign-in methods, account security and notifications."
    >
      <section className="border-border/60 bg-card/80 flex flex-col gap-4 rounded-2xl border p-5 shadow-[inset_0_1px_0_rgb(255_255_255/0.03)] sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="flex items-start gap-3">
          <span className="bg-primary/10 text-primary grid size-10 shrink-0 place-items-center rounded-xl" aria-hidden>
            <Cable className="size-5" />
          </span>
          <div>
            <h2 className="font-semibold tracking-[-0.02em]">Connections</h2>
            <p className="text-muted-foreground mt-1 text-sm">
              Manage Robinhood and trusted read-only data sources in one place.
            </p>
          </div>
        </div>
        <Link
          className="border-border/70 bg-secondary/70 hover:bg-secondary inline-flex h-10 items-center justify-center rounded-xl border px-4 text-sm font-medium"
          href="/connections"
          prefetch={false}
        >
          Manage connections
        </Link>
      </section>
      {/* Panels that need the profile (accounts/passkeys/wallets read) stream
          behind the shell; trading controls and onchain panels render
          immediately. */}
      <TradingPolicyCard />
      <OnchainAccountPanel />
      <ChainPolicyCard />
      <StockTokensView />
      <AllowancesView />
      <SessionsView />
      <Suspense fallback={<SettingsProfileSkeleton />}>
        <SettingsProfileBoundary />
      </Suspense>
      <PasskeysPanel />
      <SecuritySessions />
      <NotificationsView />
    </SectionPage>
  );
}

async function SettingsProfileBoundary() {
  const session = await requirePageSession("/settings");
  const methods = await userAuthenticationMethods(session.user.id);
  const primaryWallet = methods.wallets.find((wallet) => wallet.primary) ?? methods.wallets[0];
  const profile: Profile = {
    name:
      !methods.hasCredential && primaryWallet
        ? `Wallet ${abbreviateWalletAddress(primaryWallet.address)}`
        : session.user.name,
    email: methods.hasCredential || session.user.emailVerified ? session.user.email : null,
    emailVerified: Boolean(session.user.emailVerified),
    hasCredential: methods.hasCredential,
  };
  const twoFactorEnabled = Boolean(session.user.twoFactorEnabled);
  return (
    <>
      <AccountPanel profile={profile} />
      <CredentialPanel profile={profile} twoFactorEnabled={twoFactorEnabled} />
      <WalletsPanel twoFactorEnabled={twoFactorEnabled} />
      <TwoFactorPanel enabled={twoFactorEnabled} hasCredential={methods.hasCredential} />
    </>
  );
}

function SettingsProfileSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      <div className="h-40 animate-pulse rounded-2xl bg-white/[0.02]" />
      <div className="h-40 animate-pulse rounded-2xl bg-white/[0.02]" />
    </div>
  );
}
