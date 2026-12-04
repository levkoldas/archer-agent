"use client";
import { signOutPrivateSession } from "@/lib/private-query-lifecycle";

import Link from "next/link";
import {
  ArrowLeftRight,
  Bell,
  BookOpenText,
  Bot,
  BriefcaseBusiness,
  CandlestickChart,
  Cable,
  Clock3,
  ChevronDown,
  ListOrdered,
  ListTodo,
  LockKeyhole,
  LogOut,
  Menu,
  Rocket,
  ScanSearch,
  Search,
  SquarePen,
  UserCircle,
  X,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { BrandWordmark, PRODUCT_NAME } from "@/components/brand-mark";
import { ArcherHoldBanner } from "@/components/archer-hold-banner";
import { ArcherStatusPill } from "@/components/archer-status-pill";
import { NotificationBadge } from "@/components/notification-badge";
import { HolderPerksPanel } from "@/components/holder-perks-panel";
import { CommandSearch } from "@/components/command-search";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { toast } from "sonner";

/**
 * Workspace navigation. Connections is deliberately placed directly below
 * Agent on desktop and mobile. The separate Prices section remains
 * consolidated into Stocks.
 */
const agentNavigation = { href: "/agent", label: "Agent", icon: Bot } as const;
const connectionsNavigation = { href: "/connections", label: "Connections", icon: Cable } as const;
const stocksNavigation = { href: "/stocks", label: "Stocks", icon: CandlestickChart } as const;
const analysisNavigation = { href: "/token-analysis", label: "Token analysis", icon: ScanSearch } as const;
const terminalNavigation = { href: "/terminal", label: "Terminal", icon: ArrowLeftRight } as const;
const launchNavigation = { href: "/launch", label: "Launchpad", icon: Rocket } as const;
const researchNavigation = { href: "/research", label: "Research", icon: BookOpenText } as const;
const portfolioNavigation = { href: "/portfolio", label: "Portfolio", icon: BriefcaseBusiness } as const;
const ordersNavigation = { href: "/orders", label: "Orders", icon: ListOrdered } as const;
const watchlistsNavigation = { href: "/watchlists", label: "Watchlists", icon: Bell } as const;
const todosNavigation = { href: "/todos", label: "To-do", icon: ListTodo } as const;
const scansNavigation = { href: "/scans", label: "Scans", icon: ScanSearch } as const;
const automationsNavigation = { href: "/automations", label: "Automations", icon: Clock3 } as const;
const settingsNavigation = { href: "/settings", label: "Settings", icon: LockKeyhole } as const;

const primaryNavigation = [
  agentNavigation,
  connectionsNavigation,
  stocksNavigation,
  analysisNavigation,
  terminalNavigation,
  launchNavigation,
  researchNavigation,
  portfolioNavigation,
  ordersNavigation,
  watchlistsNavigation,
  todosNavigation,
  scansNavigation,
  automationsNavigation,
  settingsNavigation,
] as const;

/** Bottom tabs stay short so labels fit a 390px phone. Connections stays visible. */
const mobileNavigation = [agentNavigation, connectionsNavigation, researchNavigation, portfolioNavigation] as const;

const guestAccountFeatures = [
  ...primaryNavigation.filter(({ href }) => href !== "/agent" && href !== "/settings"),
] as const;

function loginHref(next: string, signup = false): string {
  const search = new URLSearchParams({ next });
  if (signup) search.set("mode", "signup");
  return `/login?${search.toString()}`;
}

export function AppShell({ children, authenticated }: { children: ReactNode; authenticated: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const activeItem = primaryNavigation.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`));
  const chatRoute = pathname === "/agent" || pathname.startsWith("/agent/");
  const ActiveIcon = chatRoute ? Bot : activeItem?.icon;
  const startNewChat = () => router.push(`/agent?new=${Date.now()}`);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOutPrivateSession();
      router.push("/agent");
      router.refresh();
    } catch {
      toast.error("Could not sign out. Try again.");
    } finally {
      setSigningOut(false);
    }
  }

  if (!authenticated) {
    const signInHref = loginHref(pathname);
    const signUpHref = loginHref(pathname, true);
    return (
      <GuestShell signInHref={signInHref} signUpHref={signUpHref} chatRoute={chatRoute} startNewChat={startNewChat}>
        {children}
      </GuestShell>
    );
  }

  return (
    <AuthenticatedShell
      pathname={pathname}
      chatRoute={chatRoute}
      activeItem={activeItem}
      ActiveIcon={ActiveIcon}
      startNewChat={startNewChat}
      signOut={signOut}
      signingOut={signingOut}
    >
      {children}
    </AuthenticatedShell>
  );
}

function AuthenticatedSidebar({
  pathname,
  startNewChat,
  signOut,
  signingOut,
  onNavigate,
  showBrand = true,
}: {
  pathname: string;
  startNewChat: () => void;
  signOut: () => Promise<void>;
  signingOut: boolean;
  onNavigate?: () => void;
  showBrand?: boolean;
}) {
  const closeMenu = () => onNavigate?.();

  return (
    <>
      {showBrand ? (
        <Link className="brand app-brand" href="/agent" aria-label={PRODUCT_NAME} onClick={closeMenu}>
          <BrandWordmark />
        </Link>
      ) : null}

      <div className="sidebar-section-label">Workspace</div>
      <nav className="nav-list">
        <button
          className="nav-link sidebar-new-chat"
          type="button"
          onClick={() => {
            startNewChat();
            closeMenu();
          }}
        >
          <span className="nav-icon" aria-hidden>
            <SquarePen size={18} />
          </span>
          <span className="nav-label">New chat</span>
        </button>
        {primaryNavigation.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              className={`nav-link ${active ? "active" : ""}`}
              href={href}
              key={href}
              prefetch={false}
              aria-current={active ? "page" : undefined}
              onClick={closeMenu}
            >
              <span className="nav-icon" aria-hidden>
                <Icon size={18} />
              </span>
              <span className="nav-label">{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="sidebar-section-label">Membership</div>
      <HolderPerksPanel authenticated className="sidebar-holder-perks" />

      <div className="sidebar-account">
        <div className="sidebar-section-label">Account</div>
        <Link
          className="nav-link account-nav-link"
          href="/settings"
          prefetch={false}
          aria-label="Account and security"
          onClick={closeMenu}
        >
          <span className="nav-icon" aria-hidden>
            <UserCircle size={19} />
          </span>
          <span className="nav-label">Account & security</span>
        </Link>
        <button
          className="nav-link account-nav-link account-sign-out"
          type="button"
          onClick={() => {
            closeMenu();
            void signOut();
          }}
          disabled={signingOut}
          aria-label="Log out"
        >
          <span className="nav-icon" aria-hidden>
            <LogOut size={18} />
          </span>
          <span className="nav-label">{signingOut ? "Logging out…" : "Log out"}</span>
        </button>
        <div className="sidebar-security-note">
          <span className="sidebar-security-dot" aria-hidden />
          <span>Protected workspace</span>
        </div>
      </div>
    </>
  );
}

function AuthenticatedShell({
  children,
  pathname,
  chatRoute,
  activeItem,
  ActiveIcon,
  startNewChat,
  signOut,
  signingOut,
}: {
  children: ReactNode;
  pathname: string;
  chatRoute: boolean;
  activeItem?: (typeof primaryNavigation)[number] | undefined;
  ActiveIcon?: (typeof primaryNavigation)[number]["icon"] | undefined;
  startNewChat: () => void;
  signOut: () => Promise<void>;
  signingOut: boolean;
}) {
  const isMobileNav = useMobileNav();
  const [menuOpen, setMenuOpen] = useState(false);
  // Close the menu when the route changes by adjusting state during render
  // (React's documented alternative to syncing it in an effect).
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    if (menuOpen) setMenuOpen(false);
  }
  const [prevIsMobileNav, setPrevIsMobileNav] = useState(isMobileNav);
  if (prevIsMobileNav !== isMobileNav) {
    setPrevIsMobileNav(isMobileNav);
    if (!isMobileNav) setMenuOpen(false);
  }
  const closeMenu = useCallback(() => setMenuOpen(false), []);

  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [closeMenu, menuOpen]);

  return (
    <div className={`workspace-shell authenticated-shell ${menuOpen ? "app-menu-open" : ""}`}>
      <aside className="sidebar app-sidebar" aria-label="Primary navigation">
        <AuthenticatedSidebar
          pathname={pathname}
          startNewChat={startNewChat}
          signOut={signOut}
          signingOut={signingOut}
        />
      </aside>

      {menuOpen && isMobileNav ? (
        <>
          <button type="button" className="guest-menu-backdrop" aria-label="Close menu" onClick={closeMenu} />
          <aside className="guest-mobile-drawer app-mobile-drawer" aria-label="Mobile navigation">
            <div className="guest-mobile-drawer-header">
              <Link className="brand app-brand" href="/agent" aria-label={PRODUCT_NAME} onClick={closeMenu}>
                <BrandWordmark />
              </Link>
              <button
                type="button"
                className="guest-menu-button guest-menu-close"
                aria-label="Close menu"
                onClick={closeMenu}
              >
                <X aria-hidden size={18} />
              </button>
            </div>
            <div className="guest-mobile-drawer-body">
              <AuthenticatedSidebar
                pathname={pathname}
                startNewChat={startNewChat}
                signOut={signOut}
                signingOut={signingOut}
                onNavigate={closeMenu}
                showBrand={false}
              />
            </div>
          </aside>
        </>
      ) : null}

      <div className={`workspace-main ${chatRoute ? "chat-route" : ""}`}>
        <header className="topbar">
          <button
            type="button"
            className="guest-menu-button app-menu-button"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X aria-hidden size={18} /> : <Menu aria-hidden size={18} />}
          </button>
          <div className="topbar-context">
            {ActiveIcon ? (
              <span className="topbar-context-icon" aria-hidden>
                <ActiveIcon size={15} />
              </span>
            ) : null}
            <div className="topbar-copy">
              <div className="topbar-title">{chatRoute ? PRODUCT_NAME : (activeItem?.label ?? PRODUCT_NAME)}</div>
              <div className="topbar-subtitle">
                {chatRoute ? "AI trading workspace" : "Portfolio intelligence & execution"}
              </div>
            </div>
          </div>
          <div className="topbar-actions">
            <ArcherStatusPill />
            <CommandSearch compact />
            <NotificationBadge />
          </div>
        </header>
        <main className={`content ${chatRoute ? "chat-content" : ""}`}>{children}</main>
      </div>

      <nav className="mobile-nav" aria-label="Mobile primary navigation">
        {mobileNavigation.map(({ href, label, icon: Icon }) => (
          <Link href={href} key={href} prefetch={false} aria-current={pathname === href ? "page" : undefined}>
            <Icon aria-hidden size={18} />
            <span>{label}</span>
          </Link>
        ))}
        <button
          type="button"
          className={menuOpen ? "is-open" : undefined}
          aria-expanded={menuOpen}
          aria-label={menuOpen ? "Close menu" : "More"}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <X aria-hidden size={18} /> : <Menu aria-hidden size={18} />}
          <span>More</span>
        </button>
      </nav>
    </div>
  );
}

function GuestAccountFeatures({ onNavigate }: { onNavigate?: () => void }) {
  const closeMenu = () => onNavigate?.();
  const [open, setOpen] = useState(false);

  return (
    <Collapsible className="guest-features-collapsible" open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="guest-features-trigger" aria-label="Account features">
        <span className="guest-sidebar-label guest-features-trigger-label">Account features</span>
        <span className="guest-features-trigger-meta">
          <span className="guest-features-count">{guestAccountFeatures.length}</span>
          <ChevronDown aria-hidden size={16} className={open ? "guest-features-chevron-open" : undefined} />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <nav className="guest-feature-list guest-feature-list-scroll" aria-label="Account features">
          {guestAccountFeatures.map(({ href, label, icon: Icon }) => (
            <Link className="guest-nav-link" href={loginHref(href)} key={href} onClick={closeMenu}>
              <Icon aria-hidden size={17} />
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      </CollapsibleContent>
    </Collapsible>
  );
}

function GuestSidebarContent({
  signInHref,
  onNavigate,
  startNewChat,
  showBrand = true,
}: {
  signInHref: string;
  onNavigate?: () => void;
  startNewChat: () => void;
  showBrand?: boolean;
}) {
  const closeMenu = () => onNavigate?.();

  return (
    <>
      {showBrand ? (
        <Link className="guest-brand" href="/agent" aria-label={PRODUCT_NAME} onClick={closeMenu}>
          <BrandWordmark />
        </Link>
      ) : null}

      <nav className="guest-nav" aria-label="Guest navigation">
        <button
          className="guest-nav-link guest-nav-primary"
          type="button"
          onClick={() => {
            startNewChat();
            closeMenu();
          }}
        >
          <SquarePen aria-hidden size={18} />
          <span>New chat</span>
        </button>
        <Link className="guest-nav-link" href={loginHref("/agent")} onClick={closeMenu}>
          <Search aria-hidden size={18} />
          <span>Search chats</span>
        </Link>
      </nav>

      <div className="guest-sidebar-section guest-sidebar-features">
        <GuestAccountFeatures {...(onNavigate ? { onNavigate } : {})} />
        <HolderPerksPanel authenticated={false} />
      </div>

      <div className="guest-sidebar-footer">
        <Link className="guest-nav-link" href={loginHref("/settings")} onClick={closeMenu}>
          <LockKeyhole aria-hidden size={17} />
          <span>Settings</span>
        </Link>
        <div className="guest-signin-card">
          <strong>Save your chats</strong>
          <p>Sign in to keep conversations, connect Robinhood, and use account features.</p>
          <Link href={signInHref} onClick={closeMenu}>
            Log in
          </Link>
        </div>
      </div>
    </>
  );
}

function useMobileNav(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      const media = window.matchMedia("(max-width: 767px)");
      media.addEventListener("change", onStoreChange);
      return () => media.removeEventListener("change", onStoreChange);
    },
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
}

function GuestShell({
  children,
  signInHref,
  signUpHref,
  chatRoute,
  startNewChat,
}: {
  children: ReactNode;
  signInHref: string;
  signUpHref: string;
  chatRoute: boolean;
  startNewChat: () => void;
}) {
  const isMobileNav = useMobileNav();
  const [menuOpen, setMenuOpen] = useState(false);
  // Close the menu when leaving the mobile layout by adjusting state during
  // render (React's documented alternative to syncing it in an effect).
  const [prevIsMobileNav, setPrevIsMobileNav] = useState(isMobileNav);
  if (prevIsMobileNav !== isMobileNav) {
    setPrevIsMobileNav(isMobileNav);
    if (!isMobileNav) setMenuOpen(false);
  }
  const closeMenu = useCallback(() => setMenuOpen(false), []);

  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [closeMenu, menuOpen]);

  return (
    <div className={`workspace-shell guest-shell ${menuOpen ? "guest-menu-open" : ""}`}>
      <aside className="sidebar guest-sidebar" aria-label="Primary navigation">
        <GuestSidebarContent signInHref={signInHref} startNewChat={startNewChat} />
      </aside>

      {menuOpen && isMobileNav ? (
        <>
          <button type="button" className="guest-menu-backdrop" aria-label="Close menu" onClick={closeMenu} />
          <aside className="guest-mobile-drawer" aria-label="Mobile navigation">
            <div className="guest-mobile-drawer-header">
              <Link className="guest-brand" href="/agent" aria-label={PRODUCT_NAME} onClick={closeMenu}>
                <BrandWordmark />
              </Link>
              <button
                type="button"
                className="guest-menu-button guest-menu-close"
                aria-label="Close menu"
                onClick={closeMenu}
              >
                <X aria-hidden size={18} />
              </button>
            </div>
            <div className="guest-mobile-drawer-body">
              <GuestSidebarContent
                signInHref={signInHref}
                onNavigate={closeMenu}
                startNewChat={startNewChat}
                showBrand={false}
              />
            </div>
          </aside>
        </>
      ) : null}

      <div className={`workspace-main guest-workspace-main ${chatRoute ? "chat-route" : ""}`}>
        <header className="topbar guest-topbar">
          <button
            type="button"
            className="guest-menu-button"
            aria-expanded={menuOpen}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X aria-hidden size={18} /> : <Menu aria-hidden size={18} />}
          </button>
          <div className="guest-topbar-actions">
            <button
              className="guest-mobile-new-chat"
              type="button"
              onClick={startNewChat}
              aria-label="New chat"
              title="New chat"
            >
              <SquarePen aria-hidden size={18} />
            </button>
            <Link className="guest-login-button" href={signInHref}>
              Log in
            </Link>
            <Link className="guest-signup-button" href={signUpHref}>
              Sign up for free
            </Link>
          </div>
        </header>
        <ArcherHoldBanner />
        <main className={`content ${chatRoute ? "chat-content" : ""}`}>{children}</main>
      </div>
    </div>
  );
}
