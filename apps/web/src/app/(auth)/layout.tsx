import type { ReactNode } from "react";
import Link from "next/link";
import { BrandWordmark, PRODUCT_NAME } from "@/components/brand-mark";
import "../app-theme.css";

/**
 * Authentication routes (login, two-factor). Deliberately outside the `(app)`
 * group so account workspace code does not ship on the auth first paint. The
 * login route adds its own narrowly scoped wallet provider because it supports
 * SIWE; two-factor remains free of the Wagmi/AppKit client stack.
 */
export default function AuthLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="auth-workspace-shell">
      <Link className="auth-brand" href="/agent" aria-label={PRODUCT_NAME}>
        <BrandWordmark eager />
      </Link>
      <main className="auth-workspace-content">{children}</main>
    </div>
  );
}
