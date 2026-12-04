import {
  ArrowRight,
  Bot,
  Check,
  CircleHelp,
  Clock3,
  Code2,
  KeyRound,
  Landmark,
  LockKeyhole,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserRoundCheck,
  WalletCards,
} from "lucide-react";
import Link from "next/link";
import { SiteAtmosphere } from "@/components/site/site-atmosphere";
import { SiteHeader } from "@/components/site/site-header";
import { ARCHER_HOLDER_TIERS } from "@/lib/archer-holder-tiers";
import { ARCHER_DEXSCREENER_URL, ARCHER_TOKEN_ADDRESS } from "@/lib/archer-token";
import { GITHUB_URL } from "@/lib/project-links";

const docsNavigation = [
  { href: "#overview", label: "Overview" },
  { href: "#get-started", label: "Get started" },
  { href: "#connect", label: "Connect Robinhood" },
  { href: "#research", label: "Research and context" },
  { href: "#trade", label: "Prepare a trade" },
  { href: "#controls", label: "Controls and approvals" },
  { href: "#automations", label: "Automations" },
  { href: "#archer-perks", label: "$ARCHER perks" },
  { href: "#reconciliation", label: "Execution outcomes" },
  { href: "#security", label: "Security boundary" },
] as const;

const quickStart = [
  {
    title: "Try guest chat",
    body: "Ask about a company, market concept, or Robinhood Chain. Guest sessions are temporary and cannot access account data or trading tools.",
    icon: MessageSquareText,
  },
  {
    title: "Create your account",
    body: "Sign up when you want saved conversations, account-aware answers, security controls, and Robinhood connection.",
    icon: UserRoundCheck,
  },
  {
    title: "Connect Robinhood",
    body: "Authorize Archer through Robinhood. Archer never asks for or stores your brokerage password.",
    icon: WalletCards,
  },
] as const;

const tradeStages = [
  {
    title: "Describe the intent",
    body: "Name the instrument, side, amount or quantity, and any order preference you already know.",
    icon: Bot,
  },
  {
    title: "Inspect the preview",
    body: "Archer resolves the account and instrument, then presents the exact order terms and relevant policy result.",
    icon: CircleHelp,
  },
  {
    title: "Approve exact terms",
    body: "Approval binds to the persisted preview. If the terms or controls change, Archer requires a new review.",
    icon: ShieldCheck,
  },
  {
    title: "Verify the result",
    body: "The application places once and records the outcome. Uncertain network results enter reconciliation instead of automatic retry.",
    icon: RefreshCw,
  },
] as const;

export function DocsPage({ appOrigin }: Readonly<{ appOrigin: string }>) {
  const launch = new URL("/agent", appOrigin).toString();

  return (
    <div className="docs-shell">
      <SiteAtmosphere />
      <SiteHeader appOrigin={appOrigin} />
      <main className="docs-main">
        <section className="docs-hero" id="overview">
          <div>
            <p className="landing-eyebrow">
              <span />
              <span className="landing-eyebrow-copy">Archer product documentation</span>
            </p>
            <h1>From first question to controlled execution.</h1>
            <p>
              A practical guide to using Archer for market research, Robinhood account context, trade preparation,
              approval, automations, and execution follow-through.
            </p>
            <div className="docs-hero-actions">
              <a className="landing-primary-button landing-primary-button-large" href={launch}>
                Open Archer
                <ArrowRight aria-hidden />
              </a>
              <a className="landing-secondary-button landing-primary-button-large" href={GITHUB_URL} target="_blank" rel="noreferrer">
                <Code2 aria-hidden />
                View GitHub
              </a>
            </div>
          </div>
          <div className="docs-hero-status">
            <span>
              <Check aria-hidden />
              Guest research
            </span>
            <span>
              <Check aria-hidden />
              Account-aware answers
            </span>
            <span>
              <Check aria-hidden />
              Approval-bound execution
            </span>
          </div>
        </section>

        <div className="docs-layout">
          <aside className="docs-sidebar">
            <span>On this page</span>
            <nav aria-label="Documentation sections">
              {docsNavigation.map((item) => (
                <a href={item.href} key={item.href}>
                  {item.label}
                </a>
              ))}
            </nav>
            <Link href="/">Back to home</Link>
          </aside>

          <div className="docs-content">
            <section className="docs-section" id="get-started">
              <div className="docs-section-heading">
                <span>01 · Get started</span>
                <h2>Choose how much context you need.</h2>
                <p>
                  Archer works immediately as a limited guest. Sign in only when you want persistent history,
                  account-specific analysis, or controlled execution.
                </p>
              </div>
              <div className="docs-card-grid">
                {quickStart.map((item) => {
                  const Icon = item.icon;
                  return (
                    <article className="docs-card" key={item.title}>
                      <Icon aria-hidden />
                      <h3>{item.title}</h3>
                      <p>{item.body}</p>
                    </article>
                  );
                })}
              </div>
              <div className="docs-note">
                <CircleHelp aria-hidden />
                <div>
                  <strong>Guest mode is intentionally limited.</strong>
                  <p>
                    It has no portfolio, brokerage, saved-history, or trading access. Guest rate limits protect the
                    shared service and reset automatically.
                  </p>
                </div>
              </div>
            </section>

            <section className="docs-section" id="connect">
              <div className="docs-section-heading">
                <span>02 · Connect Robinhood</span>
                <h2>Authorize the account. Never share credentials.</h2>
                <p>
                  In Settings, start the Robinhood connection and complete authorization with Robinhood. Archer receives
                  a scoped connection envelope; your brokerage password never enters Archer.
                </p>
              </div>
              <ol className="docs-steps">
                <li>
                  <span>1</span>
                  <div>
                    <strong>Open Settings</strong>
                    <p>Choose the Robinhood connection panel after signing in.</p>
                  </div>
                </li>
                <li>
                  <span>2</span>
                  <div>
                    <strong>Authorize with Robinhood</strong>
                    <p>Complete the provider-owned OAuth flow and return to Archer.</p>
                  </div>
                </li>
                <li>
                  <span>3</span>
                  <div>
                    <strong>Confirm connection health</strong>
                    <p>Archer reports connected, disconnected, expired, and recovery states directly in the UI.</p>
                  </div>
                </li>
              </ol>
            </section>

            <section className="docs-section" id="research">
              <div className="docs-section-heading">
                <span>03 · Research and account context</span>
                <h2>Ask for decisions, not data dumps.</h2>
                <p>
                  Archer can combine current account data with the question you ask. Be explicit about the comparison,
                  timeframe, risk, or decision you are trying to make.
                </p>
              </div>
              <div className="docs-example">
                <div>
                  <span>You</span>
                  <p>Compare my NVDA position with the rest of my portfolio and explain the concentration risk.</p>
                </div>
                <div>
                  <span>Archer</span>
                  <p>
                    I’ll inspect the position, portfolio allocation, current quote, and relevant account context before
                    summarizing the exposure and possible next steps.
                  </p>
                </div>
              </div>
              <div className="docs-feature-row">
                <span>Portfolio snapshot</span>
                <span>Positions and tax lots</span>
                <span>Quotes and charts</span>
                <span>Orders and approvals</span>
                <span>Watchlists and scans</span>
              </div>
            </section>

            <section className="docs-section" id="trade">
              <div className="docs-section-heading">
                <span>04 · Prepare a trade</span>
                <h2>A trade request becomes a durable review flow.</h2>
                <p>
                  Archer does not jump from language directly to placement. Each request passes through account
                  resolution, policy evaluation, preview, approval, and application-owned execution.
                </p>
              </div>
              <div className="docs-trade-flow">
                {tradeStages.map((stage, index) => {
                  const Icon = stage.icon;
                  return (
                    <article key={stage.title}>
                      <div>
                        <span>0{index + 1}</span>
                        <Icon aria-hidden />
                      </div>
                      <h3>{stage.title}</h3>
                      <p>{stage.body}</p>
                    </article>
                  );
                })}
              </div>
            </section>

            <section className="docs-section" id="controls">
              <div className="docs-section-heading">
                <span>05 · Controls and approvals</span>
                <h2>The model cannot overrule your policy.</h2>
                <p>
                  Trading controls are versioned application data. They are evaluated outside the language model and
                  checked again before execution.
                </p>
              </div>
              <div className="docs-control-grid">
                <article>
                  <LockKeyhole aria-hidden />
                  <h3>Confirm all by default</h3>
                  <p>Every order requires explicit approval unless you deliberately configure a narrower policy.</p>
                </article>
                <article>
                  <Landmark aria-hidden />
                  <h3>Account and notional limits</h3>
                  <p>Per-order, daily, buying-power, asset-class, and open-order limits are deterministic checks.</p>
                </article>
                <article>
                  <KeyRound aria-hidden />
                  <h3>Step-up security</h3>
                  <p>Sensitive changes require recent two-factor verification before policy can be broadened.</p>
                </article>
              </div>
            </section>

            <section className="docs-section" id="automations">
              <div className="docs-section-heading">
                <span>06 · Automations</span>
                <h2>Describe once. Evaluate deterministically.</h2>
                <p>
                  Archer can turn a natural-language schedule or market condition into a structured automation. The
                  model parses the setup once; workers evaluate the stored rule from then on.
                </p>
              </div>
              <div className="docs-automation">
                <Clock3 aria-hidden />
                <div>
                  <strong>Scheduled orders</strong>
                  <p>Run at a defined time or recurring schedule, subject to the same execution controls.</p>
                </div>
                <div>
                  <strong>Price conditions</strong>
                  <p>Evaluate market data against stored conditions without asking the model to reinterpret the rule.</p>
                </div>
              </div>
            </section>

            <section className="docs-section" id="archer-perks">
              <div className="docs-section-heading">
                <span>07 · $ARCHER perks</span>
                <h2>Hold on-chain. Unlock tiered agent headroom.</h2>
                <p>
                  $ARCHER is the membership token on Robinhood Chain. Link your wallet, hold on-chain, and Archer
                  verifies balance against tier thresholds: T1 at 1M, T2 at 5M, and T3 at 10M whole tokens.
                </p>
              </div>
              <div className="docs-note docs-archer-note">
                <Sparkles aria-hidden />
                <div>
                  <strong>Perks are product entitlements, not financial promises.</strong>
                  <p>
                    Tiers unlock workspace benefits like queue priority, badges, and experimental previews. Entitlements
                    roll out over time; the sidebar track is your live status once a wallet is linked.
                  </p>
                </div>
              </div>
              <div className="docs-card-grid docs-archer-tier-grid">
                {ARCHER_HOLDER_TIERS.map((tier) => (
                  <article className="docs-card docs-archer-tier-card" key={tier.id}>
                    <div className="docs-archer-tier-head">
                      <strong>{tier.label}</strong>
                      <span>{tier.docTitle}</span>
                    </div>
                    <p className="docs-archer-tier-threshold">
                      {tier.minTokens >= 1_000_000 ? `${tier.minTokens / 1_000_000}M` : tier.minTokens.toLocaleString()}+
                      {" "}$ARCHER
                    </p>
                    <p>{tier.docBody}</p>
                    <ul className="docs-archer-tier-list">
                      {tier.docHighlights.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </article>
                ))}
              </div>
              <div className="docs-archer-meta">
                <div>
                  <span>Contract</span>
                  <code>{ARCHER_TOKEN_ADDRESS}</code>
                </div>
                <a href={ARCHER_DEXSCREENER_URL} target="_blank" rel="noreferrer">
                  View on DexScreener
                  <ArrowRight aria-hidden />
                </a>
              </div>
            </section>

            <section className="docs-section" id="reconciliation">
              <div className="docs-section-heading">
                <span>08 · Execution outcomes</span>
                <h2>An uncertain response is not permission to retry.</h2>
                <p>
                  If a placement response is lost or ambiguous, Archer records the unresolved result and performs
                  read-only order checks. It never blindly sends the order again.
                </p>
              </div>
              <div className="docs-outcomes">
                <span>
                  <strong>Confirmed</strong>
                  <span>Robinhood returned a clear order result.</span>
                </span>
                <span>
                  <strong>Rejected</strong>
                  <span>The order was explicitly declined and is not retried.</span>
                </span>
                <span>
                  <strong>Unknown</strong>
                  <span>Archer reconciles through read-only history checks.</span>
                </span>
              </div>
            </section>

            <section className="docs-section" id="security">
              <div className="docs-section-heading">
                <span>09 · Security boundary</span>
                <h2>One agent. Narrow tools. Application-owned side effects.</h2>
                <p>
                  Archer does not expose raw order placement or cancellation tools to the model. Financial side effects
                  remain behind policy wrappers, durable state transitions, idempotency controls, and exact order IDs.
                </p>
              </div>
              <div className="docs-security-boundary">
                <ShieldCheck aria-hidden />
                <div>
                  <strong>What the agent can do</strong>
                  <p>Research, retrieve permitted context, prepare previews, explain outcomes, and request approval.</p>
                </div>
                <ArrowRight aria-hidden />
                <div>
                  <strong>What the application owns</strong>
                  <p>Policy, approval validation, placement, cancellation, persistence, locking, and reconciliation.</p>
                </div>
              </div>
            </section>

            <section className="docs-next">
              <div>
                <span>Ready to try it?</span>
                <h2>Start as a guest. Connect when context matters.</h2>
              </div>
              <a className="landing-primary-button landing-primary-button-large" href={launch}>
                Launch Archer
                <ArrowRight aria-hidden />
              </a>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
