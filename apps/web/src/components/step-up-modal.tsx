"use client";

import { KeyRound, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type StepUpResult = { verified: boolean; stepUpVerifiedAt?: string };

/**
 * §13.4 step-up verification modal. The user proves a recent TOTP or backup
 * code; the server stamps the session marker before the caller proceeds.
 */
export function StepUpModal(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVerified: (result: StepUpResult) => void;
}) {
  const [code, setCode] = useState("");
  const [method, setMethod] = useState<"totp" | "backup_code">("totp");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function verify() {
    if (code.trim().length < 6) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/settings/security/step-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: code.trim(), method }),
      });
      const body = (await response.json()) as { verified?: boolean; stepUpVerifiedAt?: string; error?: string };
      if (!response.ok || !body.verified) {
        setError("Verification failed. Check the code and try again.");
        return;
      }
      setCode("");
      props.onVerified({
        verified: true,
        ...(body.stepUpVerifiedAt ? { stepUpVerifiedAt: body.stepUpVerifiedAt } : {}),
      });
      props.onOpenChange(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-sm p-6">
        <DialogTitle className="flex items-center gap-2">
          <KeyRound className="size-4" />
          Security verification
        </DialogTitle>
        <DialogDescription>
          To protect this change, enter a code from your authenticator app or use one of your backup codes.
        </DialogDescription>
        <div className="space-y-3 pt-2">
          <div className="flex gap-2">
            <Button
              variant={method === "totp" ? "default" : "outline"}
              size="sm"
              type="button"
              onClick={() => {
                setMethod("totp");
                setError(undefined);
              }}
            >
              Authenticator code
            </Button>
            <Button
              variant={method === "backup_code" ? "default" : "outline"}
              size="sm"
              type="button"
              onClick={() => {
                setMethod("backup_code");
                setError(undefined);
              }}
            >
              Backup code
            </Button>
          </div>
          <div className="space-y-1">
            <Label htmlFor="step-up-code">{method === "totp" ? "6-digit authenticator code" : "Backup code"}</Label>
            <Input
              id="step-up-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void verify();
              }}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder={method === "totp" ? "123456" : "xxxxx-xxxxx"}
            />
          </div>
          {error && <p className="text-destructive text-sm">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => props.onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void verify()} disabled={busy || code.trim().length < 6}>
              <ShieldCheck className="size-4" />
              {busy ? "Verifying…" : "Verify"}
            </Button>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
