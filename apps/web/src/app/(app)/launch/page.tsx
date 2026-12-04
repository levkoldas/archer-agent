import { Suspense } from "react";
import { SectionPage } from "@/components/section-page";
import { TokenLaunchWorkspace } from "@/components/token-launch/token-launch-workspace";
import { requirePageSession } from "@/lib/page-session";

export default function LaunchPage() {
  return (
    <SectionPage
      eyebrow="Robinhood Chain"
      title="Launch a token on Robinhood Chain"
      description="Use a guided Instant Launch, deploy your own fee strategy, or compose any protocol-valid LiquidityLauncher flow."
    >
      <Suspense fallback={<div className="h-[36rem] animate-pulse rounded-2xl bg-white/[0.02]" />}>
        <LaunchContent />
      </Suspense>
    </SectionPage>
  );
}

async function LaunchContent() {
  await requirePageSession("/launch");
  return <TokenLaunchWorkspace />;
}
