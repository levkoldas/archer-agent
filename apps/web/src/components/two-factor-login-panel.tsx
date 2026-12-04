"use client";

import { KeyRound, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { authClient, clearAuthReturnTo } from "@/lib/auth-client";

export function TwoFactorLoginPanel({ callbackURL }: { callbackURL: string }) {
  const [method, setMethod] = useState<"totp" | "backup">("totp");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function verify() {
    if (code.trim().length < 6) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const result =
        method === "totp"
          ? await authClient.twoFactor.verifyTotp({ code: code.trim(), trustDevice: true })
          : await authClient.twoFactor.verifyBackupCode({ code: code.trim() });
      if (result.error) {
        setMessage("That code could not be verified. Check it and try again.");
        return;
      }
      clearAuthReturnTo();
      window.location.assign(callbackURL);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-panel">
      <div className="two-factor-login-icon"><KeyRound aria-hidden size={20} /></div>
      <div className="segmented">
        <button type="button" aria-pressed={method === "totp"} onClick={() => setMethod("totp")}>Authenticator</button>
        <button type="button" aria-pressed={method === "backup"} onClick={() => setMethod("backup")}>Backup code</button>
      </div>
      <label>
        {method === "totp" ? "Authenticator code" : "Backup code"}
        <input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") void verify(); }}
          inputMode={method === "totp" ? "numeric" : "text"}
          autoComplete="one-time-code"
          placeholder={method === "totp" ? "123456" : "Enter a backup code"}
        />
      </label>
      {message && <p className="inline-notice">{message}</p>}
      <button className="button" type="button" disabled={busy || code.trim().length < 6} onClick={() => void verify()}>
        <ShieldCheck aria-hidden size={16} />
        {busy ? "Verifying…" : "Continue"}
      </button>
      <p className="auth-note">This verification completes the sign-in started with your password, passkey, or wallet.</p>
    </div>
  );
}
