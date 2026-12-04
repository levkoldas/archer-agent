"use client";

import { ShieldAlert, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { clearPrivateQueries } from "@/lib/private-query-lifecycle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type Profile = {
  name: string;
  email: string | null;
  emailVerified: boolean;
  hasCredential: boolean;
};

/** Profile, privacy disclosure, and irreversible account deletion. */
export function AccountPanel({ profile }: { profile: Profile }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const deleting = useRef(false);

  async function deleteAccount() {
    if (deleting.current || (profile.hasCredential && !password)) return;
    if (
      !window.confirm(
        "Delete your account permanently? This cannot be undone. Robinhood remains in control of your brokerage records.",
      )
    )
      return;
    if (!window.confirm("Final confirmation: delete all Archer Agent account data?")) return;

    deleting.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      const { data, error } = await authClient.deleteUser(profile.hasCredential ? { password } : {});
      if (error) {
        setMessage(error.code === "INVALID_PASSWORD"
          ? "That password is incorrect. Try again."
          : error.code === "SESSION_EXPIRED"
            ? "Sign in again before deleting your account."
            : "Unable to delete the account. Refresh this page before trying again.");
        return;
      }
      if (!data?.success || data.message !== "User deleted") {
        setMessage("Account deletion was not confirmed. Check your account before trying again.");
        return;
      }
      await clearPrivateQueries();
      window.location.replace("/");
    } catch {
      setMessage("Could not confirm account deletion. Refresh this page before trying again.");
    } finally {
      deleting.current = false;
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Account</CardTitle>
        <CardDescription>Profile, data & privacy disclosure, and account deletion.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Account</dt>
            <dd className="font-medium text-right">{profile.name}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Email</dt>
            <dd className="font-medium text-right">{profile.email ?? "Not added"}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Email verified</dt>
            <dd>
              {!profile.email ? (
                <span className="text-muted-foreground">—</span>
              ) : profile.emailVerified ? (
                <span className="text-positive">Yes</span>
              ) : (
                <span className="text-destructive">No</span>
              )}
            </dd>
          </div>
        </dl>

        <div className="space-y-3 rounded-xl border border-accent/25 bg-accent/[0.07] p-4 shadow-[inset_0_1px_0_rgb(255_255_255/0.025)]">
          <div className="flex items-center gap-2 text-sm font-medium">
            <ShieldAlert className="size-4" />
            Data & privacy disclosure
          </div>
          <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
            <li>Relevant account information and messages may be processed to answer your requests.</li>
            <li>Balances, positions and order status are retrieved from your connected Robinhood account.</li>
            <li>Archer Agent does not use your messages to train its models or for advertising analytics.</li>
            <li>You can disconnect Robinhood or delete this account at any time. Your brokerage records remain with Robinhood.</li>
          </ul>
        </div>

        <div className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/[0.045] p-4 shadow-[inset_0_1px_0_rgb(255_255_255/0.02)]">
          <div className="text-sm font-medium">Delete account</div>
          <p className="text-muted-foreground text-sm">
            Deleting your account disconnects Robinhood, disables automations and removes your application data. Your
            Robinhood brokerage account and brokerage records are not deleted.
          </p>
          <p className="text-muted-foreground text-xs">
            {profile.hasCredential
              ? "Confirm your current password before deletion."
              : "Passwordless accounts must have a recently created authenticated session before deletion."}
          </p>
          {message && <p role="alert" className="text-destructive text-sm">{message}</p>}
          <div className="flex max-w-sm items-end gap-2">
            {profile.hasCredential && (
              <div className="flex-1 space-y-1">
                <Label htmlFor="delete-password">Password</Label>
                <Input
                  id="delete-password"
                  type="password"
                  autoComplete="current-password"
                  disabled={busy}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Confirm to delete"
                />
              </div>
            )}
            <Button
              type="button"
              variant="destructive"
              onClick={() => void deleteAccount()}
              disabled={busy || (profile.hasCredential && !password)}
            >
              <Trash2 className="size-4" />
              {busy ? "Deleting…" : "Delete account"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
