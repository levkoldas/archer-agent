import type { ReactNode } from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { archerTheme, HEIGHT, SAFE, WIDTH, type BackgroundKind } from "../theme";
import { spaceGrotesk } from "../fonts";
import { VideoShell } from "../kit/shell";

function StillFrame({
  background,
  children,
}: {
  background: BackgroundKind;
  children: ReactNode;
}) {
  return (
    <VideoShell background={background} music={false}>
      <AbsoluteFill
        style={{
          width: WIDTH,
          height: HEIGHT,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: `${SAFE.top + 28}px 228px ${SAFE.bottom + 24}px ${SAFE.left + 24}px`,
          boxSizing: "border-box",
          fontFamily: spaceGrotesk,
        }}
      >
        {children}
      </AbsoluteFill>
    </VideoShell>
  );
}

function Eyebrow({ children }: { children: string }) {
  return (
    <div
      style={{
        color: archerTheme.primary,
        fontSize: 16,
        fontWeight: 600,
        letterSpacing: "0.14em",
        textTransform: "uppercase",
        marginBottom: 12,
      }}
    >
      {children}
    </div>
  );
}

function Title({ children }: { children: string }) {
  return (
    <div
      style={{
        color: archerTheme.foreground,
        fontSize: 52,
        fontWeight: 700,
        lineHeight: 1.05,
        letterSpacing: "-0.03em",
      }}
    >
      {children}
    </div>
  );
}

function Subtitle({ children }: { children: string }) {
  return (
    <div style={{ color: archerTheme.muted, fontSize: 22, lineHeight: 1.45, marginTop: 14, maxWidth: 760 }}>{children}</div>
  );
}

const METRICS = [
  { label: "Revenue (TTM)", value: "$416B", context: "FY2025 · SEC Company Facts" },
  { label: "Operating margin", value: "31.5%", context: "Operating income / revenue" },
  { label: "Free cash flow", value: "$109B", context: "OCF − capital expenditure" },
  { label: "Net debt", value: "$51.2B", context: "Total debt − eligible cash" },
  { label: "P/E", value: "32.4x", context: "Market cap / TTM net income" },
  { label: "FCF yield", value: "3.1%", context: "FCF / enterprise value" },
] as const;

export function ResearchMetricsStill() {
  return (
    <StillFrame background="spotlight">
      <div>
        <Eyebrow>Shipped · issuer overview</Eyebrow>
        <Title>Six numbers. Every one dated.</Title>
        <Subtitle>Revenue, margins, cash generation — on the issuer page, with the period and the source sitting under the figure.</Subtitle>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 16, marginTop: 40 }}>
        {METRICS.map((metric) => (
          <div
            key={metric.label}
            style={{
              padding: "22px 24px",
              borderRadius: 16,
              border: `1px solid ${archerTheme.borderStrong}`,
              background: archerTheme.card,
            }}
          >
            <div style={{ color: archerTheme.muted, fontSize: 13, letterSpacing: "0.08em", textTransform: "uppercase" }}>
              {metric.label}
            </div>
            <div style={{ color: archerTheme.foreground, fontSize: 36, fontWeight: 700, marginTop: 8, fontVariantNumeric: "tabular-nums" }}>
              {metric.value}
            </div>
            <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 8 }}>{metric.context}</div>
          </div>
        ))}
      </div>
      <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 28 }}>
        Archer · AAPL sample · sourced SEC observations, not a screenshot of a 10-K
      </div>
    </StillFrame>
  );
}

const SCREEN_ROWS = [
  { ticker: "AAPL", name: "Apple Inc.", margin: "31.5%", growth: "+6.2%", fcf: "3.1%", coverage: "Full" },
  { ticker: "MSFT", name: "Microsoft", margin: "44.8%", growth: "+14.1%", fcf: "2.4%", coverage: "Full" },
  { ticker: "NVDA", name: "NVIDIA", margin: "55.8%", growth: "+78.0%", fcf: "2.9%", coverage: "Full" },
  { ticker: "AVGO", name: "Broadcom", margin: "38.2%", growth: "+24.6%", fcf: "3.8%", coverage: "Full" },
] as const;

export function ResearchScreenerStill() {
  return (
    <StillFrame background="mesh">
      <div>
        <Eyebrow>Research · screener</Eyebrow>
        <Title>Find the names that earn.</Title>
        <Subtitle>Operating margin, TTM growth, FCF yield — filter the Stock Token universe, then open the issuer.</Subtitle>
      </div>
      <div style={{ display: "flex", gap: 10, marginTop: 28, flexWrap: "wrap" }}>
        {["Manufacturing", "Op. margin ≥ 20%", "Revenue growth TTM", "FCF yield ≥ 2%", "Full coverage"].map((chip) => (
          <span
            key={chip}
            style={{
              padding: "8px 14px",
              borderRadius: 999,
              border: `1px solid ${archerTheme.borderStrong}`,
              background: archerTheme.primarySoft,
              color: archerTheme.primary,
              fontSize: 15,
              fontWeight: 600,
            }}
          >
            {chip}
          </span>
        ))}
      </div>
      <div
        style={{
          marginTop: 28,
          borderRadius: 16,
          border: `1px solid ${archerTheme.border}`,
          overflow: "hidden",
          background: archerTheme.card,
        }}
      >
        <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left" }}>
          <thead>
            <tr style={{ color: archerTheme.muted, fontSize: 13 }}>
              {["Ticker", "Issuer", "Op. margin", "Rev. growth", "FCF yield", "Coverage"].map((head) => (
                <th key={head} style={{ padding: "14px 20px", fontWeight: 500 }}>
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {SCREEN_ROWS.map((row) => (
              <tr key={row.ticker} style={{ borderTop: `1px solid ${archerTheme.border}` }}>
                <td style={{ padding: "14px 20px", color: archerTheme.primary, fontWeight: 700 }}>{row.ticker}</td>
                <td style={{ padding: "14px 20px", color: archerTheme.foreground, fontWeight: 600 }}>{row.name}</td>
                <td style={{ padding: "14px 20px", color: archerTheme.foreground, fontVariantNumeric: "tabular-nums" }}>{row.margin}</td>
                <td style={{ padding: "14px 20px", color: archerTheme.foreground, fontVariantNumeric: "tabular-nums" }}>{row.growth}</td>
                <td style={{ padding: "14px 20px", color: archerTheme.foreground, fontVariantNumeric: "tabular-nums" }}>{row.fcf}</td>
                <td style={{ padding: "14px 20px", color: archerTheme.muted }}>{row.coverage}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 22 }}>
        Archer · /research/screener · sample desk, illustrative figures
      </div>
    </StillFrame>
  );
}

const VALUATION = [
  { label: "Market cap", value: "$3.41T", formula: "shares × RHJ underlier" },
  { label: "Enterprise value", value: "$3.46T", formula: "market cap + net debt" },
  { label: "P/E", value: "32.4x", formula: "market cap / TTM net income" },
  { label: "FCF yield", value: "3.1%", formula: "free cash flow / EV" },
] as const;

export function ResearchValuationStill() {
  return (
    <StillFrame background="bands">
      <div>
        <Eyebrow>Research · valuation</Eyebrow>
        <Title>A multiple that shows its homework.</Title>
        <Subtitle>Every ratio keeps the inputs. If cash, shares, or income isn’t there, the multiple stays unavailable — it doesn’t invent a number.</Subtitle>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginTop: 40 }}>
        {VALUATION.map((item) => (
          <div
            key={item.label}
            style={{
              padding: "24px 26px",
              borderRadius: 16,
              border: `1px solid ${archerTheme.border}`,
              background: archerTheme.card,
            }}
          >
            <div style={{ color: archerTheme.muted, fontSize: 14, letterSpacing: "0.08em", textTransform: "uppercase" }}>
              {item.label}
            </div>
            <div style={{ color: archerTheme.foreground, fontSize: 40, fontWeight: 700, marginTop: 8, fontVariantNumeric: "tabular-nums" }}>
              {item.value}
            </div>
            <div style={{ color: archerTheme.primary, fontSize: 16, marginTop: 10, fontFamily: spaceGrotesk }}>{item.formula}</div>
          </div>
        ))}
      </div>
      <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 28 }}>
        Archer · AAPL sample · RHJ underlier for market cap · SEC facts for the rest
      </div>
    </StillFrame>
  );
}

export function ResearchArticleBanner() {
  return (
    <VideoShell background="void" music={false} hideCornerLogo>
      <AbsoluteFill
        style={{
          width: WIDTH,
          height: HEIGHT,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: `${SAFE.top + 40}px 160px ${SAFE.bottom + 40}px ${SAFE.left + 40}px`,
          boxSizing: "border-box",
          fontFamily: spaceGrotesk,
        }}
      >
        <div
          style={{
            position: "absolute",
            right: 80,
            top: 120,
            width: 520,
            height: 520,
            borderRadius: 999,
            background: "radial-gradient(circle, rgba(94,228,160,0.18) 0%, rgba(94,228,160,0) 68%)",
            pointerEvents: "none",
          }}
        />
        <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 28 }}>
          <Img src={staticFile("archer-mark.png")} style={{ width: 64, height: 64, borderRadius: 14 }} />
          <span
            style={{
              color: archerTheme.foreground,
              fontSize: 20,
              fontWeight: 700,
              letterSpacing: "0.16em",
            }}
          >
            ARCHER
          </span>
        </div>
        <div
          style={{
            color: archerTheme.primary,
            fontSize: 16,
            fontWeight: 600,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            marginBottom: 18,
          }}
        >
          Now live
        </div>
        <div
          style={{
            color: archerTheme.foreground,
            fontSize: 76,
            fontWeight: 700,
            lineHeight: 0.98,
            letterSpacing: "-0.04em",
            maxWidth: 1100,
          }}
        >
          Read the issuer.
        </div>
        <div
          style={{
            color: archerTheme.muted,
            fontSize: 28,
            lineHeight: 1.4,
            marginTop: 22,
            maxWidth: 820,
          }}
        >
          Equity Research on Archer — sourced statements, filings, and metrics over the Stock Token universe.
        </div>
        <div
          style={{
            marginTop: 40,
            color: archerTheme.foreground,
            fontSize: 18,
            fontWeight: 600,
            letterSpacing: "0.04em",
          }}
        >
          Archer Agent / Research
        </div>
      </AbsoluteFill>
    </VideoShell>
  );
}
