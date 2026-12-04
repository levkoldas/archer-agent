"use client";
import { signOutPrivateSession } from "@/lib/private-query-lifecycle";

import { KeyRound, LogIn, MailCheck, ShieldCheck } from "lucide-react";
import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ApiClientError, apiErrorMessage, apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StepUpModal } from "@/components/step-up-modal";

type CredentialProfile = {
  email: string | null;
  emailVerified: boolean;
  hasCredential: boolean;
};

export function CredentialPanel({
  profile,
  twoFactorEnabled,
}: {
  profile: CredentialProfile;
  twoFactorEnabled: boolean;
}) {
  const [email, setEmail] = useState(profile.email ?? "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [needsReauthentication, setNeedsReauthentication] = useState(false);
  const pendingSensitiveAction = useRef<(() => Promise<void>) | null>(null);
  const router = useRouter();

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
      setMessage(apiErrorMessage(error, "Unable to update this sign-in method. Try again."));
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
      setMessage(apiErrorMessage(error, "Unable to update this sign-in method. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function requestEmailVerification() {
    const nextEmail = email.trim();
    if (!nextEmail) return;
    await executeSensitive(async () => {
      const result = await apiFetch<{ requested: boolean; alreadyVerified?: boolean }>("/api/settings/security/email", {
        method: "POST",
        body: JSON.stringify({ newEmail: nextEmail }),
      });
      if (result.alreadyVerified) {
        setMessage("That email address is already verified on this account.");
        return;
      }
      setMessage("Verification link sent. Open it from that inbox to finish linking the email address.");
      toast.success("Verification email sent");
    });
  }

  async function addCredential() {
    if (password.length < 12) {
      setMessage("Use a password with at least 12 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setMessage("The password confirmation does not match.");
      return;
    }
    await executeSensitive(async () => {
      await apiFetch<{ configured: boolean }>("/api/settings/security/credential", {
        method: "POST",
        body: JSON.stringify({ newPassword: password }),
      });
      setPassword("");
      setConfirmPassword("");
      toast.success("Email and password sign-in enabled");
      router.refresh();
    });
  }

  async function reauthenticate() {
    setBusy(true);
    try {
      await signOutPrivateSession();
      router.push("/login?next=%2Fsettings");
    } catch {
      setMessage("Could not sign out. Try again before changing your sign-in method.");
    } finally {
      setBusy(false);
    }
  }

  const canAddCredential = !profile.hasCredential && Boolean(profile.email) && profile.emailVerified;
  const emailChanged =
    email.trim().length > 0 && email.trim().toLowerCase() !== (profile.email ?? "").trim().toLowerCase();

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-4" />
            Email & password
          </CardTitle>
          <CardDescription>
            {profile.hasCredential
              ? "Your verified email and password are one sign-in method. Wallets and passkeys remain linked to the same account."
              : "Wallet- or passkey-first accounts can add a verified email and password without creating a second account."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {message && <p className="text-muted-foreground text-sm">{message}</p>}
          {needsReauthentication && (
            <div className="compact-surface-row flex flex-col gap-3 p-3.5 text-sm sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium">Recent authentication required</p>
                <p className="text-muted-foreground text-xs">
                  Sign in again before adding or changing a durable sign-in method.
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void reauthenticate()} disabled={busy}>
                <LogIn className="size-4" />
                Sign in again
              </Button>
            </div>
          )}

          {profile.email && (
            <div className="flex items-center gap-2 text-sm">
              {profile.emailVerified ? (
                <MailCheck className="text-positive size-4" aria-hidden />
              ) : (
                <KeyRound className="text-muted-foreground size-4" aria-hidden />
              )}
              <span className="min-w-0 truncate">{profile.email}</span>
              <span className="text-muted-foreground text-xs">
                {profile.emailVerified ? "Verified" : "Verification pending"}
              </span>
            </div>
          )}

          <div className="max-w-lg space-y-2">
            <Label htmlFor="security-email">{profile.email ? "Change sign-in email" : "Add sign-in email"}</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="security-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
              />
              <Button
                variant="outline"
                onClick={() => void requestEmailVerification()}
                disabled={busy || !email.trim() || (Boolean(profile.email) && !emailChanged)}
              >
                {profile.email ? "Verify new email" : "Verify email"}
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              The address changes only after you open the verification link sent to the new inbox.
            </p>
          </div>

          {canAddCredential && (
            <div className="subtle-surface max-w-lg space-y-3 p-4">
              <div className="flex items-center gap-2 text-sm font-medium">
                <ShieldCheck className="size-4" aria-hidden />
                Add password sign-in
              </div>
              <p className="text-muted-foreground text-xs">
                This adds credentials to this account; it does not replace or unlink your wallet or passkeys.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="new-signin-password">Password</Label>
                  <Input
                    id="new-signin-password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="12+ characters"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="confirm-signin-password">Confirm password</Label>
                  <Input
                    id="confirm-signin-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                  />
                </div>
              </div>
              <Button onClick={() => void addCredential()} disabled={busy || password.length < 12 || !confirmPassword}>
                Enable email & password
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <StepUpModal open={stepUpOpen} onOpenChange={setStepUpOpen} onVerified={() => void retryAfterStepUp()} />
    </>
  );
}
