import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bot,
  BookOpenText,
  Check,
  CircleDollarSign,
  Clock3,
  Code2,
  LockKeyhole,
  MessageSquareText,
  Radio,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  WalletCards,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import meshLogo from "@/assets/brand/mesh-logo.png";
import mppWordmark from "@/assets/brand/mpp-wordmark.png";
import oddyseyMark from "@/assets/brand/oddysey-mark.png";
import robinhoodWordmark from "@/assets/brand/robinhood-wordmark.png";
import { ArchitectureStage } from "@/components/site/architecture-stage";
import { LandingStage } from "@/components/site/landing-stage";
import { SiteAtmosphere } from "@/components/site/site-atmosphere";
import { Reveal } from "@/components/site/site-reveal";
import { SiteHeader } from "@/components/site/site-header";
import { LandingContractPill } from "@/components/site/landing-contract-pill";
import { GITHUB_URL, X_URL } from "@/lib/project-links";

const MESH_URL = "https://meshgateway.co/";
const ODDYSEY_URL = "https://oddysey.dev/";

const capabilities = [
  {
    label: "Understand",
    title: "One conversation, real account context",
    body: "Move from a market question to portfolio-aware analysis without stitching together tabs, screenshots, and disconnected tools.",
    details: ["Quotes, positions and buying power", "Conversation history and search"],
    icon: MessageSquareText,
    accent: "lime",
  },
  {
    label: "Prepare",
    title: "Inspectable orders, not hidden actions",
    body: "Archer converts intent into an exact order preview with instrument, side, quantity, order type, and estimated notional.",
    details: ["Exact terms before approval", "Preview expiry prevents stale execution"],
    icon: CircleDollarSign,
    accent: "violet",
  },
  {
    label: "Connect",
    title: "Robinhood stays the account layer",
    body: "Connect through Robinhood authorization and keep execution tied to the account you already use, without exposing credentials to Archer.",
    details: ["OAuth connection", "No brokerage password collection"],
    icon: WalletCards,
    accent: "blue",
  },
  {
    label: "Control",
    title: "Deterministic policy before every trade",
    body: "Application-owned checks enforce order limits, daily exposure, asset permissions, buying power, and approval requirements.",
    details: ["Confirm-all by default", "Limits evaluated outside the model"],
    icon: ShieldCheck,
    accent: "amber",
  },
  {
    label: "Discover",
    title: "Market intelligence that leads somewhere",
    body: "Turn quotes, watchlists, scans, charts, and position context into a clear next action, or a reason to do nothing.",
    details: ["Structured scanners", "Position and market context"],
    icon: ScanSearch,
    accent: "cyan",
  },
  {
    label: "Monitor",
    title: "Automations with fixed rules",
    body: "Describe the setup once, then let deterministic workers evaluate schedules and market conditions without improvising new instructions.",
    details: ["Scheduled and price conditions", "One-shot execution boundaries"],
    icon: Clock3,
    accent: "rose",
  },
] as const;

const executionSteps = [
  {
    label: "Express intent",
    title: "Ask in market language",
    body: "Research an asset, inspect your account, or describe the trade you want prepared.",
    output: "A structured request",
    icon: Bot,
  },
  {
    label: "Resolve and check",
    title: "Ground it in the account",
    body: "Archer resolves the instrument, account, buying power, trading controls, and current market context.",
    output: "A policy-checked preview",
    icon: LockKeyhole,
  },
  {
    label: "Inspect and approve",
    title: "See the exact order",
    body: "Review side, quantity, order type, notional, and expiry before making the approval decision.",
    output: "Your explicit authorization",
    icon: ShieldCheck,
  },
  {
    label: "Place once and verify",
    title: "Execute without blind retries",
    body: "The application performs one placement attempt and reconciles uncertain results through read-only checks.",
    output: "A confirmed or reconciled result",
    icon: Radio,
  },
] as const;

export function LandingPage({ appOrigin }: Readonly<{ appOrigin: string }>) {
  const launch = new URL("/agent", appOrigin).toString();

  return (
    <div className="landing-shell">
      <SiteAtmosphere />
      <SiteHeader appOrigin={appOrigin} />
      <main className="landing-main">
        <section className="landing-hero">
          <Reveal className="landing-hero-copy">
            <p className="landing-eyebrow">
              <span />
              <span className="landing-eyebrow-copy">The agent layer for Robinhood Chain</span>
            </p>
            <h1>
              <span className="landing-hero-title-main">From market intent.</span>
              <span>To controlled execution.</span>
            </h1>
            <p className="landing-hero-subtitle">
              Archer brings research, portfolio context, policy checks, human approval, and Robinhood execution into one
              accountable workflow.
            </p>
            <div className="landing-hero-actions">
              <a className="landing-primary-button landing-primary-button-large" href={launch}>
                Launch app
                <ArrowUpRight aria-hidden />
              </a>
              <Link className="landing-secondary-button landing-primary-button-large" href="/docs">
                <BookOpenText aria-hidden />
                Read docs
              </Link>
              <a
                className="landing-icon-button"
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                aria-label="View Archer Agent on GitHub"
              >
                <Code2 aria-hidden />
              </a>
            </div>
            <div className="landing-token-row" id="archer-token" aria-label="$ARCHER token status">
              <span className="landing-token-pill">$ARCHER</span>
              <LandingContractPill />
            </div>
            <div className="landing-trust-row" aria-label="Product principles">
              <span>
                <Check aria-hidden />
                No wallet setup
              </span>
              <span>
                <Check aria-hidden />
                Human approval
              </span>
              <span>
                <Check aria-hidden />
                In-app execution
              </span>
            </div>
          </Reveal>
          <Reveal className="landing-hero-visual">
            <LandingStage />
          </Reveal>
        </section>

        <Reveal className="landing-credits">
          <div className="landing-credit-group" id="ecosystem">
            <span>Ecosystem</span>
            <div className="landing-credit-marks">
              <Image
                className="landing-robinhood-logo"
                src={robinhoodWordmark}
                sizes="6.4rem"
                alt="Robinhood"
              />
              <Image className="landing-mpp-logo" src={mppWordmark} alt="MPP" unoptimized />
            </div>
          </div>
          <div className="landing-credit-group" id="partners">
            <span>Partners</span>
            <div className="landing-credit-marks">
              <a
                className="landing-partner-link"
                href={MESH_URL}
                target="_blank"
                rel="noreferrer"
                aria-label="Mesh, machine payments on Robinhood Chain (opens in a new tab)"
              >
                <Image
                  className="landing-mesh-logo"
                  src={meshLogo}
                  sizes="1.35rem"
                  alt="Mesh"
                />
                <span className="landing-partner-name">Mesh</span>
              </a>
              <a
                className="landing-partner-link"
                href={ODDYSEY_URL}
                target="_blank"
                rel="noreferrer"
                aria-label="Oddysey, AI agents for onchain equities (opens in a new tab)"
              >
                <Image
                  className="landing-oddysey-logo"
                  src={oddyseyMark}
                  sizes="1.35rem"
                  alt="Oddysey"
                />
                <span className="landing-partner-name">Oddysey</span>
              </a>
            </div>
          </div>
        </Reveal>

        <Reveal className="landing-section landing-flow-section" id="workflow">
          <div className="landing-section-heading">
            <p className="landing-section-kicker">The controlled path</p>
            <h2>An agent can prepare. Only the application can execute.</h2>
            <p>
              The model helps interpret what you mean. Durable, deterministic services decide what is allowed and bind
              every approval to the order you actually reviewed.
            </p>
          </div>
          <div className="landing-flow">
            <div className="landing-flow-line" />
            {executionSteps.map((step, index) => {
              const Icon = step.icon;
              return (
                <div className="landing-flow-step" key={step.label}>
                  <div className="landing-flow-step-top">
                    <span className="landing-flow-number">0{index + 1}</span>
                    <span className="landing-flow-icon">
                      <Icon aria-hidden />
                    </span>
                  </div>
                  <div className="landing-flow-step-copy">
                    <span>{step.label}</span>
                    <strong>{step.title}</strong>
                    <p>{step.body}</p>
                  </div>
                  <small>
                    <Check aria-hidden />
                    {step.output}
                  </small>
                  {index < executionSteps.length - 1 ? <ArrowRight aria-hidden className="landing-flow-arrow" /> : null}
                </div>
              );
            })}
          </div>
        </Reveal>

        <Reveal className="landing-section" id="product">
          <div className="landing-section-heading">
            <p className="landing-section-kicker">What we built</p>
            <h2>One workspace around the whole decision.</h2>
            <p>
              Archer is more than a chat box attached to a broker. It connects the information, controls, and durable
              state needed to move safely from research to action.
            </p>
          </div>
          <div className="landing-capability-grid">
            {capabilities.map((capability) => {
              const Icon = capability.icon;
              return (
                <article className={`landing-capability-card is-${capability.accent}`} key={capability.title}>
                  <div className="landing-capability-topline">
                    <span className="landing-capability-icon">
                      <Icon aria-hidden />
                    </span>
                    <span>{capability.label}</span>
                  </div>
                  <div className="landing-capability-copy">
                    <h3>{capability.title}</h3>
                    <p>{capability.body}</p>
                  </div>
                  <ul>
                    {capability.details.map((detail) => (
                      <li key={detail}>
                        <Check aria-hidden />
                        {detail}
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        </Reveal>

        <Reveal className="landing-section landing-chain-section">
          <div className="landing-chain-copy">
            <p className="landing-section-kicker">Under the conversation</p>
            <h2>A complete control plane for agentic trading.</h2>
            <p>
              Each layer has one job. The model interprets intent, the policy layer constrains it, and application-owned
              execution handles the irreversible boundary.
            </p>
            <div className="landing-chain-facts">
              <span>
                <Activity aria-hidden />
                Persisted run state
              </span>
              <span>
                <LockKeyhole aria-hidden />
                Exact approval binding
              </span>
              <span>
                <RefreshCw aria-hidden />
                Read-only reconciliation
              </span>
            </div>
          </div>
          <ArchitectureStage />
        </Reveal>

        <Reveal className="landing-section landing-resources-section" id="resources">
          <div className="landing-section-heading">
            <p className="landing-section-kicker">Learn and inspect</p>
            <h2>Understand the product. Inspect the implementation.</h2>
            <p>
              Start with the customer journey, then go as deep as you need. The documentation explains every boundary;
              the repository shows how those boundaries are enforced.
            </p>
          </div>
          <div className="landing-resource-grid">
            <Link className="landing-resource-card is-docs" href="/docs">
              <span className="landing-resource-icon">
                <BookOpenText aria-hidden />
              </span>
              <div>
                <small>Product documentation</small>
                <h3>From first question to verified execution</h3>
                <p>Guest mode, Robinhood connection, account context, previews, approvals, controls, and automations.</p>
              </div>
              <span className="landing-resource-action">
                Read the docs
                <ArrowRight aria-hidden />
              </span>
            </Link>
            <a className="landing-resource-card is-github" href={GITHUB_URL} target="_blank" rel="noreferrer">
              <span className="landing-resource-icon">
                <Code2 aria-hidden />
              </span>
              <div>
                <small>Source code</small>
                <h3>See the system behind the interface</h3>
                <p>Explore the Next.js application, deterministic trade state machine, workers, and policy boundaries.</p>
              </div>
              <span className="landing-resource-action">
                Open GitHub
                <ArrowUpRight aria-hidden />
              </span>
            </a>
          </div>
        </Reveal>

        <Reveal className="landing-token-section">
          <div>
            <p className="landing-section-kicker">$ARCHER</p>
            <h2>The network chapter comes next.</h2>
            <p>
              The product comes first. Token details and the verified contract address will appear here when the
              $ARCHER launch is ready.
            </p>
          </div>
          <div className="landing-token-status">
            <span>$ARCHER</span>
            <button type="button" disabled>
              0x2ca41249485eb6f71981872461d0fca32058fd78
            </button>
          </div>
        </Reveal>

        <Reveal className="landing-final-cta">
          <div>
            <p className="landing-section-kicker">Start with a question</p>
            <h2>Research freely. Execute deliberately.</h2>
            <p>Try Archer as a guest, then connect Robinhood when you want account-aware answers and controlled actions.</p>
          </div>
          <div className="landing-final-actions">
            <Link className="landing-secondary-button landing-primary-button-large" href="/docs">
              Read docs
            </Link>
            <a className="landing-primary-button landing-primary-button-large" href={launch}>
              Launch app
              <ArrowUpRight aria-hidden />
            </a>
          </div>
        </Reveal>
      </main>
      <footer className="landing-footer">
        <div className="landing-footer-top">
          <div className="landing-footer-brand">
            <strong>Archer Agent</strong>
            <span>Research, controls, and agentic execution on Robinhood Chain.</span>
          </div>
          <div className="landing-footer-columns">
            <div>
              <strong>Product</strong>
              <Link href="/#workflow">How it works</Link>
              <Link href="/#product">Capabilities</Link>
              <a href={launch}>Launch app</a>
            </div>
            <div>
              <strong>Resources</strong>
              <Link href="/docs">Documentation</Link>
              <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                GitHub
              </a>
            </div>
            <div>
              <strong>Community</strong>
              <a href={X_URL} target="_blank" rel="noreferrer">
                X · @archeragentAI
              </a>
              <span className="landing-footer-token">
                <span className="landing-footer-token-label">$ARCHER</span>
                <LandingContractPill />
              </span>
            </div>
            <div>
              <strong>Partners</strong>
              <a href={MESH_URL} target="_blank" rel="noreferrer">
                Mesh
              </a>
              <a href={ODDYSEY_URL} target="_blank" rel="noreferrer">
                Oddysey
              </a>
            </div>
          </div>
        </div>
        <div className="landing-footer-bottom">
          <span>© {new Date().getFullYear()} Archer Agent</span>
          <span>Trade execution always remains subject to your controls and approval.</span>
          <span>Archer is not affiliated with Robinhood.</span>
        </div>
      </footer>
    </div>
  );
}
