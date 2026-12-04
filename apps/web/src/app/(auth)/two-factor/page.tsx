import { redirect } from "next/navigation";
import { SectionPage } from "@/components/section-page";
import { TwoFactorLoginPanel } from "@/components/two-factor-login-panel";
import { getPageSession, sanitizePageReturnTo } from "@/lib/page-session";
import { sessionNeedsSecondFactor } from "@/lib/session";

export default async function TwoFactorPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const params = await searchParams;
  const returnTo = sanitizePageReturnTo(typeof params.next === "string" ? params.next : undefined);
  const session = await getPageSession();
  if (session?.user && !sessionNeedsSecondFactor(session)) redirect(returnTo);

  return (
    <SectionPage
      eyebrow="Two-step verification"
      title="Verify it’s you"
      description="Enter a code from your authenticator app or use a backup code to finish signing in."
    >
      <TwoFactorLoginPanel callbackURL={returnTo} />
    </SectionPage>
  );
}
