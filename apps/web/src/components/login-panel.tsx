"use client";

import { Fingerprint } from "lucide-react";
import { useState, type FormEvent } from "react";
import { WalletAuthButton } from "@/components/wallet-auth-button";
import { authClient, rememberAuthReturnTo } from "@/lib/auth-client";

/** Mirrors the server policy in packages/auth/src/server.ts (§13.1). */
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Better Auth client errors carry `code`, `message` and `status`. The raw
 * code/status are logged (browser + server-side onAPIError), never shown
 * verbatim; customers only ever see the sanitized messages below.
 */
type AuthClientError = {
  code?: string | undefined;
  message?: string | undefined;
  status?: number | undefined;
};

function errorStatus(error: AuthClientError | null | undefined): number | undefined {
  return error?.status;
}

/** Log the raw Better Auth error code/status for diagnostics. */
function logAuthError(action: string, error: AuthClientError | null | undefined): void {
  if (!error) return;
  // Password values are never part of the error object; logging code/status is
  // safe. Server-side the Better Auth onAPIError hook records the same data.
  console.error(`[auth] ${action} failed`, { code: error.code, message: error.message, status: errorStatus(error) });
}

/**
 * Map Better Auth error codes to safe, customer-facing messages. Unknown
 * codes, 5xx responses and internal failures fall back to a controlled
 * generic message — raw database/internal errors are never displayed.
 */
function safeErrorMessage(error: AuthClientError | null | undefined, mode: "signin" | "signup"): string {
  const status = errorStatus(error);
  if (status === 429) {
    return "Too many attempts. Wait a moment and try again.";
  }
  switch (error?.code) {
    case "PASSWORD_TOO_SHORT":
      return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
    case "PASSWORD_TOO_LONG":
      return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    case "INVALID_PASSWORD":
      return "Enter a valid password.";
    case "INVALID_EMAIL_OR_PASSWORD":
      return "Incorrect email or password.";
    case "EMAIL_NOT_VERIFIED":
      return "This account is not verified yet. Check your inbox for a verification link, or use Resend verification below.";
    case "FAILED_TO_CREATE_USER":
      return "We couldn't create the account right now. Try again in a moment.";
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      // Only reachable when email verification is not required. Keep the
      // existing-email response ambiguous to avoid email enumeration.
      return mode === "signup"
        ? "Check your inbox for a verification link. If nothing arrives, use Resend verification or try signing in."
        : "Sign-in failed. Check your credentials.";
    case "RATE_LIMITED":
      return "Too many attempts. Wait a moment and try again.";
    default:
      break;
  }
  if (status !== undefined && status >= 500) {
    return mode === "signup"
      ? "We couldn't create the account right now. Try again in a moment."
      : "Sign-in is temporarily unavailable. Try again in a moment.";
  }
  return mode === "signup"
    ? "Unable to create the account. Check your details and try again."
    : "Sign-in failed. Check your credentials, or resend verification if this account is not verified.";
}

type ValidationResult =
  | { ok: true; email: string; password: string; name: string }
  | { ok: false; message: string };

/** Explicit pre-flight validation (name/email are trimmed before submit). */
function validateInputs(
  mode: "signin" | "signup",
  rawEmail: string,
  rawPassword: string,
  rawName: string,
): ValidationResult {
  const email = rawEmail.trim();
  const name = rawName.trim();
  const password = rawPassword;
  if (!email) return { ok: false, message: "Enter your email address." };
  if (!EMAIL_PATTERN.test(email)) return { ok: false, message: "Enter a valid email address." };
  if (!password) return { ok: false, message: "Enter your password." };
  if (mode === "signup") {
    if (!name) return { ok: false, message: "Enter your name." };
    if (password.length < PASSWORD_MIN_LENGTH) {
      return { ok: false, message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` };
    }
    if (password.length > PASSWORD_MAX_LENGTH) {
      return { ok: false, message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters.` };
    }
  }
  return { ok: true, email, password, name };
}

export function LoginPanel({
  callbackURL = "/agent",
  initialMode = "signin",
}: {
  callbackURL?: string;
  initialMode?: "signin" | "signup";
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"signin" | "signup">(initialMode);
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [showVerificationResend, setShowVerificationResend] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validated = validateInputs(mode, email, password, name);
    if (!validated.ok) {
      setMessage(validated.message);
      return;
    }
    setBusy(true);
    setMessage(undefined);
    try {
      rememberAuthReturnTo(callbackURL);
      if (mode === "signin") {
        const result = await authClient.signIn.email({
          email: validated.email,
          password: validated.password,
          callbackURL,
        });
        if (result.error) {
          logAuthError("sign-in", result.error);
          setShowVerificationResend(true);
          setMessage(safeErrorMessage(result.error, "signin"));
        }
      } else {
        const result = await authClient.signUp.email({
          email: validated.email,
          password: validated.password,
          name: validated.name,
          callbackURL,
        });
        if (result.error) {
          logAuthError("sign-up", result.error);
          setMessage(safeErrorMessage(result.error, "signup"));
        } else {
          // Success stays deliberately ambiguous: with requireEmailVerification
          // enabled, Better Auth returns a success-like response for already
          // registered emails to prevent enumeration.
          setShowVerificationResend(true);
          setMessage(
            "Check your inbox for a verification link. If nothing arrives, use Resend verification or try signing in.",
          );
        }
      }
    } catch (error) {
      logAuthError(mode === "signin" ? "sign-in" : "sign-up", {
        message: error instanceof Error ? error.message : String(error),
      });
      setMessage("Network error — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function resendVerification() {
    setBusy(true);
    setMessage(undefined);
    try {
      rememberAuthReturnTo(callbackURL);
      const result = await authClient.sendVerificationEmail({ email: email.trim(), callbackURL });
      if (result.error) {
        logAuthError("resend-verification", result.error);
        setMessage(safeErrorMessage(result.error, "signup"));
        return;
      }
      setShowVerificationResend(true);
      setMessage("Verification email queued. Check your inbox and spam folder.");
    } catch (error) {
      logAuthError("resend-verification", { message: error instanceof Error ? error.message : String(error) });
      setMessage("Network error — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signInWithPasskey() {
    setBusy(true);
    setMessage(undefined);
    try {
      rememberAuthReturnTo(callbackURL);
      const result = await authClient.signIn.passkey();
      if (result.error) {
        logAuthError("passkey-sign-in", result.error);
        setMessage("Passkey sign-in failed. Try again or use another sign-in method.");
        return;
      }
      window.location.assign(callbackURL);
    } catch (error) {
      logAuthError("passkey-sign-in", { message: error instanceof Error ? error.message : String(error) });
      setMessage("Network error — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-panel" onSubmit={(event) => void submit(event)}>
      <div className="segmented">
        <button type="button" onClick={() => setMode("signin")} aria-pressed={mode === "signin"}>
          Sign in
        </button>
        <button type="button" onClick={() => setMode("signup")} aria-pressed={mode === "signup"}>
          Create account
        </button>
      </div>
      {mode === "signup" && (
        <label>
          Name
          <input autoComplete="name" maxLength={100} required value={name} onChange={(event) => setName(event.target.value)} />
        </label>
      )}
      <label>
        Email
        <input
          type="email"
          autoComplete="email"
          maxLength={254}
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      <label>
        Password
        <input
          type="password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          minLength={mode === "signup" ? PASSWORD_MIN_LENGTH : undefined}
          maxLength={PASSWORD_MAX_LENGTH}
          required
        />
        {mode === "signup" && (
          <span className="field-hint">
            At least {PASSWORD_MIN_LENGTH} characters, at most {PASSWORD_MAX_LENGTH}.
          </span>
        )}
      </label>
      {message && <p className="inline-notice">{message}</p>}
      <button className="button" disabled={busy} type="submit">
        {busy ? "Working…" : mode === "signin" ? "Sign in" : "Create account"}
      </button>
      {showVerificationResend && (
        <button
          className="passkey-auth-button"
          type="button"
          onClick={() => void resendVerification()}
          disabled={busy || !email.trim()}
        >
          Resend verification email
        </button>
      )}
      {mode === "signin" && (
        <button className="passkey-auth-button" type="button" onClick={() => void signInWithPasskey()} disabled={busy}>
          <Fingerprint aria-hidden size={18} />
          Sign in with passkey
        </button>
      )}
      <WalletAuthButton callbackURL={callbackURL} />
      <p className="auth-note">
        Wallet and passkey sign-in can be linked to the same account from Settings. Wallet authentication is separate
        from your Robinhood brokerage connection.
      </p>
    </form>
  );
}
