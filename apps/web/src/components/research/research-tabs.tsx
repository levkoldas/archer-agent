"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const tabs = [
  ["Overview", ""],
  ["Financials", "/financials"],
  ["Filings & events", "/filings"],
  ["Valuation", "/valuation"],
  ["Peers", "/peers"],
  ["Notes", "/notes"],
] as const;

export function ResearchTabs({ securityId }: { securityId: string }) {
  const pathname = usePathname();
  const base = `/research/${encodeURIComponent(securityId)}`;
  return (
    <nav aria-label="Security research sections" className="overflow-x-auto border-b border-border/60">
      <div className="flex min-w-max gap-1">
        {tabs.map(([label, suffix]) => {
          const href = `${base}${suffix}`;
          const active = suffix ? pathname.startsWith(href) : pathname === base;
          return (
            <Link
              key={suffix}
              prefetch={false}
              href={href}
              aria-current={active ? "page" : undefined}
              className={`rounded-t-lg px-3 py-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary ${active ? "border-b-2 border-primary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
