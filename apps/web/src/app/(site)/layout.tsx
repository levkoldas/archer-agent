import type { ReactNode } from "react";
import "../landing.css";

// The Geist fonts are loaded once in the root layout; the marketing pages
// re-use those CSS variables instead of declaring duplicate @font-face rules.
export default function SiteLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="site-marketing">{children}</div>;
}
