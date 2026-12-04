import { redirect } from "next/navigation";
import { isLocalDevAuthBypassEnabled } from "@robinhood-agent/auth/server";
import { LoginPanel } from "@/components/login-panel";
import { SectionPage } from "@/components/section-page";
import { getPageSession, sanitizePageReturnTo } from "@/lib/page-session";
import { sessionNeedsSecondFactor } from "@/lib/session";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; mode?: string | string[] }>;
}) {
  const params = await searchParams;
  const returnTo = sanitizePageReturnTo(typeof params.next === "string" ? params.next : undefined);
  if (isLocalDevAuthBypassEnabled()) {
    redirect(`/api/dev/login?next=${encodeURIComponent(returnTo)}`);
  }
  const session = await getPageSession();
  if (session?.user) {
    if (sessionNeedsSecondFactor(session)) redirect(`/two-factor?next=${encodeURIComponent(returnTo)}`);
    redirect(returnTo);
  }
  const initialMode = params.mode === "signup" ? "signup" : "signin";

  return (
    <SectionPage
      eyebrow="Secure account access"
      title={initialMode === "signup" ? "Create your account" : "Welcome back"}
      description={
        initialMode === "signup"
          ? "Create an account to save chats, connect Robinhood, and unlock account features."
          : "Sign in to save chats, connect Robinhood, and access your account features."
      }
    >
      <LoginPanel callbackURL={returnTo} initialMode={initialMode} />
    </SectionPage>
  );
}
