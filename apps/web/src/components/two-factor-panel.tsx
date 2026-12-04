"use client";

import { KeyRound, ShieldCheck, ShieldOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type EnableResponse =
  | { method: "totp"; totpURI: string; backupCodes: string[] }
  | { method: "otp" }
  | { message?: string };

function parseTotpUri(uri: string | undefined): { secret: string; issuer: string; account: string } {
  if (!uri) return { secret: "", issuer: "", account: "" };
  try {
    const url = new URL(uri);
    const secret = url.searchParams.get("secret") ?? "";
    const issuer = url.searchParams.get("issuer") ?? "";
    const account = (url.pathname.split(":")[1] ?? "").replace(/^\//, "");
    return { secret, issuer, account };
  } catch {
    return { secret: "", issuer: "", account: "" };
  }
}

function credentialBody(hasCredential: boolean, password: string, extra: Record<string, unknown> = {}) {
  return JSON.stringify({ ...extra, ...(hasCredential ? { password } : {}) });
}

export function TwoFactorPanel({ enabled, hasCredential }: { enabled: boolean; hasCredential: boolean }) {
  const [isEnabled, setIsEnabled] = useState(enabled);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"idle" | "verify" | "backup">("idle");
  const [totpUri, setTotpUri] = useState<string>();
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function enable() {
    setBusy(true);
    setMessage(undefined);
    try {
      const response = await fetch("/api/auth/two-factor/enable", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: credentialBody(hasCredential, password, { method: "totp" }),
      });
      const body = (await response.json()) as EnableResponse;
      if (!response.ok || !("method" in body) || body.method !== "totp") {
        setMessage(
          hasCredential
            ? "Unable to enable two-factor authentication. Check your password and try again."
            : "Unable to enable two-factor authentication. Sign in again and try once more.",
        );
        return;
      }
      setTotpUri(body.totpURI);
      setBackupCodes(body.backupCodes ?? []);
      setStep("verify");
      toast.success("Authenticator ready", {
        description: "Add the setup key to your authenticator, then enter a code to finish enabling two-factor authentication.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode() {
    setBusy(true);
    setMessage(undefined);
    try {
      const response = await fetch("/api/auth/two-factor/verify-totp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, trustDevice: true }),
      });
      const body = (await response.json()) as { status?: boolean; message?: string };
      if (!response.ok || body.status === false) {
        setMessage("Invalid code. Check your authenticator and try again.");
        return;
      }
      setIsEnabled(true);
      setStep("backup");
      setPassword("");
      toast.success("Two-factor active", { description: "Save your backup codes somewhere safe." });
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setMessage(undefined);
    try {
      const response = await fetch("/api/auth/two-factor/disable", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: credentialBody(hasCredential, password),
      });
      if (!response.ok) {
        setMessage(
          hasCredential
            ? "Unable to disable two-factor authentication. Check your password and try again."
            : "Unable to disable two-factor authentication. Sign in again and try once more.",
        );
        return;
      }
      setIsEnabled(false);
      setStep("idle");
      setPassword("");
      setBackupCodes([]);
      setTotpUri(undefined);
      toast.success("Two-factor disabled");
    } finally {
      setBusy(false);
    }
  }

  async function regenerateBackupCodes() {
    setBusy(true);
    setMessage(undefined);
    try {
      const response = await fetch("/api/auth/two-factor/generate-backup-codes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: credentialBody(hasCredential, password),
      });
      const body = (await response.json()) as { backupCodes?: string[]; message?: string };
      if (!response.ok) {
        setMessage(
          hasCredential
            ? "Unable to generate backup codes. Check your password and try again."
            : "Unable to generate backup codes. Sign in again and try once more.",
        );
        return;
      }
      setBackupCodes(body.backupCodes ?? []);
      setStep("backup");
    } finally {
      setBusy(false);
    }
  }

  const totp = parseTotpUri(totpUri);
  const needsPassword = hasCredential && !password;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {isEnabled ? <ShieldCheck className="text-positive size-4" /> : <KeyRound className="size-4" />}
          Two-factor authentication
        </CardTitle>
        <CardDescription>
          Protect email, passkey and wallet sign-ins with an authenticator app and one-time backup codes.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {message && <p className="text-destructive text-sm">{message}</p>}

        {!isEnabled && step === "idle" && (
          <div className="flex flex-col gap-3">
            {hasCredential ? (
              <div className="space-y-2">
                <Label htmlFor="2fa-password">Current password</Label>
                <Input
                  id="2fa-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Required to enable two-factor"
                />
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">
                This account has no password. Your current wallet or passkey session authorizes enrollment; you will
                confirm the authenticator code before two-factor protection becomes active.
              </p>
            )}
            <Button onClick={() => void enable()} disabled={busy || needsPassword}>
              <KeyRound className="size-4" />
              Enable two-factor
            </Button>
          </div>
        )}

        {step === "verify" && (
          <div className="space-y-3">
            <p className="text-muted-foreground text-sm">
              Add this setup key to your authenticator app{totp.issuer ? ` (${totp.issuer})` : ""}, then enter a code to
              confirm.
            </p>
            {totp.secret && <pre className="code-surface overflow-x-auto p-3 font-mono text-xs">{totp.secret}</pre>}
            <div className="flex gap-2">
              <Input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="6-digit code"
                inputMode="numeric"
                autoComplete="one-time-code"
              />
              <Button onClick={() => void verifyCode()} disabled={busy || code.trim().length < 6}>
                Confirm
              </Button>
            </div>
          </div>
        )}

        {step === "backup" && backupCodes.length > 0 && (
          <div className="space-y-3">
            <p className="text-muted-foreground text-sm">
              Store these backup codes in a safe place. Each code can be used once.
            </p>
            <pre className="code-surface overflow-x-auto p-3 font-mono text-xs">{backupCodes.join("\n")}</pre>
          </div>
        )}

        {isEnabled && (
          <div className="flex flex-col gap-3">
            {hasCredential && (
              <div className="space-y-2">
                <Label htmlFor="2fa-password-disable">Password</Label>
                <Input
                  id="2fa-password-disable"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Required to change two-factor"
                />
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void regenerateBackupCodes()} disabled={busy || needsPassword}>
                Regenerate backup codes
              </Button>
              <Button variant="destructive" onClick={() => void disable()} disabled={busy || needsPassword}>
                <ShieldOff className="size-4" />
                Disable
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
