import type { ReactNode } from "react";
import { AbsoluteFill } from "remotion";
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
    <div style={{ color: archerTheme.muted, fontSize: 22, lineHeight: 1.45, marginTop: 14, maxWidth: 720 }}>{children}</div>
  );
}

const CONNECTION_BARS = [
  { name: "Robinhood Trading", runs: 12, calls: 28, success: 96, color: archerTheme.primary },
  { name: "CoinGecko", runs: 8, calls: 14, success: 100, color: "#7ee0c5" },
  { name: "News feed", runs: 5, calls: 9, success: 89, color: archerTheme.accent },
  { name: "Dune Analytics", runs: 0, calls: 0, success: 0, color: "rgba(255,255,255,0.22)" },
] as const;

const RECEIPT_BARS = [
  { name: "Stock token chart", source: "Archer", ms: 420 },
  { name: "Coin price lookup", source: "CoinGecko", ms: 380 },
  { name: "Portfolio snapshot", source: "Robinhood", ms: 510 },
] as const;

const MAX_RUNS = 12;
const MAX_MS = 510;

export function ConnectionUsageGraph() {
  return (
    <VideoShell background="mesh" music={false}>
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
        <div>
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
            Connections · this week
          </div>
          <div
            style={{
              color: archerTheme.foreground,
              fontSize: 52,
              fontWeight: 700,
              lineHeight: 1.05,
              letterSpacing: "-0.03em",
            }}
          >
            Usage you can actually read
          </div>
          <div style={{ color: archerTheme.muted, fontSize: 22, lineHeight: 1.45, marginTop: 14, maxWidth: 640 }}>
            Runs, calls, and success rate — per source. No mystery log.
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 40 }}>
          {CONNECTION_BARS.map((row) => (
            <div key={row.name}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={{ color: archerTheme.foreground, fontSize: 18, fontWeight: 600 }}>{row.name}</span>
                <span style={{ color: archerTheme.muted, fontSize: 16, fontVariantNumeric: "tabular-nums" }}>
                  {row.runs} runs · {row.calls} calls · {row.success ? `${row.success}%` : "—"}
                </span>
              </div>
              <div
                style={{
                  height: 14,
                  borderRadius: 99,
                  background: "rgba(255,255,255,0.06)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${(row.runs / MAX_RUNS) * 100}%`,
                    height: "100%",
                    borderRadius: 99,
                    background: row.color,
                  }}
                />
              </div>
            </div>
          ))}
        </div>
        <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 28 }}>
          Archer · weekly connection usage · sample desk
        </div>
      </AbsoluteFill>
    </VideoShell>
  );
}

export function RunReceiptGraph() {
  return (
    <VideoShell background="grid" music={false}>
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
        <div>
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
            Run receipt
          </div>
          <div
            style={{
              color: archerTheme.foreground,
              fontSize: 52,
              fontWeight: 700,
              lineHeight: 1.05,
              letterSpacing: "-0.03em",
            }}
          >
            Every tool. Exact latency.
          </div>
          <div style={{ color: archerTheme.muted, fontSize: 22, lineHeight: 1.45, marginTop: 14, maxWidth: 640 }}>
            One reply. Three calls. 1.2s total. 100% succeeded.
          </div>
        </div>
        <div style={{ display: "flex", gap: 22, marginTop: 44, alignItems: "flex-end", height: 280 }}>
          {RECEIPT_BARS.map((bar) => (
            <div key={bar.name} style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
              <div
                style={{
                  color: archerTheme.primary,
                  fontSize: 28,
                  fontWeight: 700,
                  marginBottom: 10,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {bar.ms} ms
              </div>
              <div
                style={{
                  height: `${(bar.ms / MAX_MS) * 200}px`,
                  borderRadius: "14px 14px 6px 6px",
                  background: `linear-gradient(180deg, ${archerTheme.primary} 0%, rgba(94,228,160,0.35) 100%)`,
                }}
              />
              <div style={{ color: archerTheme.foreground, fontSize: 16, fontWeight: 600, marginTop: 12 }}>{bar.name}</div>
              <div style={{ color: archerTheme.muted, fontSize: 13, marginTop: 4 }}>{bar.source}</div>
            </div>
          ))}
        </div>
        <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 24 }}>
          Archer · sample run · AAPL chart + price + portfolio
        </div>
      </AbsoluteFill>
    </VideoShell>
  );
}

const HEALTH = [
  { name: "Robinhood Trading", status: "Enabled", tone: "ok" as const, detail: "Last discovery 2m ago" },
  { name: "CoinGecko", status: "Enabled", tone: "ok" as const, detail: "14 calls this week" },
  { name: "News feed", status: "Reconnect required", tone: "warn" as const, detail: "OAuth refresh expired" },
  { name: "Dune Analytics", status: "Discovery required", tone: "warn" as const, detail: "No eligible read tools yet" },
];

export function ConnectionHealthStill() {
  return (
    <StillFrame background="bands">
      <div>
        <Eyebrow>Connections · diagnostics</Eyebrow>
        <Title>See the state. Fix the right one.</Title>
        <Subtitle>Enabled, reconnect, discovery, tool review — on the card, not in a support ticket.</Subtitle>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginTop: 40 }}>
        {HEALTH.map((row) => (
          <div
            key={row.name}
            style={{
              padding: "22px 24px",
              borderRadius: 16,
              border: `1px solid ${row.tone === "ok" ? archerTheme.borderStrong : "rgba(248,113,113,0.35)"}`,
              background: archerTheme.card,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <span style={{ color: archerTheme.foreground, fontSize: 20, fontWeight: 700 }}>{row.name}</span>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  padding: "5px 10px",
                  borderRadius: 999,
                  background: row.tone === "ok" ? archerTheme.primarySoft : "rgba(248,113,113,0.16)",
                  color: row.tone === "ok" ? archerTheme.primary : archerTheme.destructive,
                  whiteSpace: "nowrap",
                }}
              >
                {row.status}
              </span>
            </div>
            <div style={{ color: archerTheme.muted, fontSize: 15, marginTop: 10 }}>{row.detail}</div>
          </div>
        ))}
      </div>
      <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 28 }}>
        Archer · live discovery + last error on every connection
      </div>
    </StillFrame>
  );
}

const CHART_POINTS = [42, 48, 45, 51, 49, 58, 55, 62, 59, 67, 71, 68, 74];

export function ChartsInChatStill() {
  const max = Math.max(...CHART_POINTS);
  const min = Math.min(...CHART_POINTS);
  const w = 720;
  const h = 220;
  const path = CHART_POINTS.map((value, index) => {
    const x = (index / (CHART_POINTS.length - 1)) * w;
    const y = h - ((value - min) / (max - min)) * h;
    return `${index === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");

  return (
    <StillFrame background="spotlight">
      <div>
        <Eyebrow>Shipped · agent chat</Eyebrow>
        <Title>The chart lives in the thread.</Title>
        <Subtitle>Ask for AAPL. Get the Stock Token chart on the reply — not a tab you have to go find.</Subtitle>
      </div>
      <div
        style={{
          marginTop: 36,
          padding: "22px 24px",
          borderRadius: 18,
          border: `1px solid ${archerTheme.borderStrong}`,
          background: archerTheme.card,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <div>
            <div style={{ color: archerTheme.foreground, fontSize: 22, fontWeight: 700 }}>AAPL</div>
            <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 4 }}>Stock Token · in-chat chart</div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ color: archerTheme.foreground, fontSize: 32, fontWeight: 700 }}>$227.14</div>
            <div style={{ color: archerTheme.primary, fontSize: 16, fontWeight: 600 }}>+1.8% session</div>
          </div>
        </div>
        <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} style={{ marginTop: 18, display: "block" }}>
          <path d={path} fill="none" stroke={archerTheme.primary} strokeWidth="4" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      </div>
      <div style={{ color: archerTheme.muted, fontSize: 14, marginTop: 22 }}>
        Archer · showStockTokenChart · resolved in the run
      </div>
    </StillFrame>
  );
}
