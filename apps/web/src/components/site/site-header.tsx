"use client";

import { ArrowUpRight, Menu, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef } from "react";
import { BrandMark, BrandWordmark, PRODUCT_NAME } from "@/components/brand-mark";
import { GITHUB_URL, X_URL } from "@/lib/project-links";

const NAV_LINKS = [
  { href: "/#workflow", label: "How it works" },
  { href: "/#product", label: "Product" },
] as const;

const ICON_LINKS = [
  { href: "/docs", label: "Documentation", icon: "docs" as const },
  { href: GITHUB_URL, label: "GitHub", icon: "github" as const },
  { href: X_URL, label: "X, @archeragentAI", icon: "x" as const },
] as const;

function isExternalNavLink(href: string): boolean {
  return href.startsWith("http://") || href.startsWith("https://");
}

function IconGlyph({ icon }: Readonly<{ icon: "docs" | "github" | "x" }>) {
  if (icon === "docs") {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
        <path
          fill="currentColor"
          d="M3.2 1.5h6.1L12.8 4v10.5H3.2A1.2 1.2 0 0 1 2 13.3V2.7c0-.66.54-1.2 1.2-1.2Zm6.3.7v2.3h2.4L9.5 2.2ZM4.4 7.1h7.2v1.1H4.4V7.1Zm0 2.4h7.2v1.1H4.4V9.5Zm0 2.4h4.8v1.1H4.4v-1.1Z"
        />
      </svg>
    );
  }
  if (icon === "github") {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
        <path
          fill="currentColor"
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.7 7.7 0 0 1 8 3.8c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path
        fill="currentColor"
        d="M12.6 1.5h2.2L10.1 7.1 15.5 14.5h-3.7L8.7 9.9 5 14.5H2.8l5.1-6L2 1.5h3.8l2.8 4.1 3.9-4.1Zm-.8 11.7h1.2L4.3 2.7H3L11.8 13.2Z"
      />
    </svg>
  );
}

function IconLink({
  href,
  label,
  icon,
  onClick,
}: Readonly<{
  href: string;
  label: string;
  icon: "docs" | "github" | "x";
  onClick?: () => void;
}>) {
  const external = isExternalNavLink(href);
  const inner = <IconGlyph icon={icon} />;

  if (external) {
    return (
      <a href={href} target="_blank" rel="noreferrer" aria-label={label} onClick={onClick}>
        {inner}
      </a>
    );
  }

  return (
    <Link href={href} aria-label={label} {...(onClick ? { onClick } : {})}>
      {inner}
    </Link>
  );
}

export function SiteHeader({ appOrigin }: Readonly<{ appOrigin: string }>) {
  const launch = new URL("/agent", appOrigin).toString();
  const menuId = useId();
  const menuRef = useRef<HTMLDetailsElement>(null);

  const closeMenu = useCallback(() => {
    if (menuRef.current) menuRef.current.open = false;
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeMenu]);

  return (
    <header className="landing-header">
      <div className="landing-header-island">
        <div className="landing-header-bar">
          <div className="landing-header-lead">
            <Link className="landing-brand" href="/" aria-label={PRODUCT_NAME} onClick={closeMenu}>
              <BrandWordmark className="landing-brand-wordmark" />
              <BrandMark className="landing-brand-mark" />
            </Link>
            <nav className="landing-nav landing-nav-desktop" aria-label="Marketing navigation">
              {NAV_LINKS.map((link) => (
                <Link key={link.href} href={link.href}>
                  {link.label}
                </Link>
              ))}
            </nav>
          </div>

          <div className="landing-header-actions">
            <nav className="landing-icon-cluster landing-nav-desktop-only" aria-label="Docs and social">
              {ICON_LINKS.map((link) => (
                <IconLink key={link.href} href={link.href} label={link.label} icon={link.icon} />
              ))}
            </nav>

            <details ref={menuRef} className="landing-menu">
              <summary className="landing-menu-button" aria-controls={menuId} aria-label="Open menu">
                <span className="landing-menu-button-inner">
                  <Menu aria-hidden className="landing-menu-icon-open" size={18} />
                  <X aria-hidden className="landing-menu-icon-close" size={18} />
                </span>
              </summary>
              <div className="landing-mobile-menu" id={menuId}>
                <nav className="landing-mobile-menu-nav" aria-label="Marketing navigation">
                  {NAV_LINKS.map((link) => (
                    <Link key={link.href} href={link.href} onClick={closeMenu}>
                      {link.label}
                    </Link>
                  ))}
                  {ICON_LINKS.map((link) =>
                    isExternalNavLink(link.href) ? (
                      <a key={link.href} href={link.href} target="_blank" rel="noreferrer" onClick={closeMenu}>
                        {link.label}
                      </a>
                    ) : (
                      <Link key={link.href} href={link.href} onClick={closeMenu}>
                        {link.label}
                      </Link>
                    ),
                  )}
                </nav>
                <div className="landing-mobile-menu-meta">
                  <Link className="landing-mobile-menu-token" href="/#archer-token" onClick={closeMenu}>
                    $ARCHER
                  </Link>
                </div>
              </div>
            </details>

            <a className="landing-primary-button landing-header-button" href={launch}>
              Launch app
              <ArrowUpRight aria-hidden />
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}
