"use client";

import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/react";
import { siweClient, twoFactorClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
  plugins: [
    passkeyClient(),
    siweClient(),
    twoFactorClient({
      onTwoFactorRedirect() {
        const returnTo = window.sessionStorage.getItem("auth:return-to") ?? "/agent";
        window.location.assign(`/two-factor?next=${encodeURIComponent(returnTo)}`);
      },
    }),
  ],
});

export function rememberAuthReturnTo(returnTo: string): void {
  window.sessionStorage.setItem("auth:return-to", returnTo);
}

export function clearAuthReturnTo(): void {
  window.sessionStorage.removeItem("auth:return-to");
}

