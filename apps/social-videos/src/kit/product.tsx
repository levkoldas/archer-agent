import { interpolate, useCurrentFrame } from "remotion";
import { archerTheme } from "../theme";
import { spaceGrotesk } from "../fonts";
import { Glow } from "./chrome";

const font = spaceGrotesk;

function ChatBubble({ role, children }: { role: "user" | "assistant"; children: React.ReactNode }) {
  const isUser = role === "user";
  return (
    <div style={{ display: "flex", justifyContent: isUser ? "flex-end" : "flex-start", marginBottom: 12 }}>
      <div
        style={{
          maxWidth: "82%",
          padding: "12px 16px",
          borderRadius: isUser ? "18px 18px 6px 18px" : "6px 18px 18px 18px",
          background: isUser
            ? `linear-gradient(180deg, rgba(94,228,160,0.2), rgba(94,228,160,0.08))`
            : archerTheme.card,
          border: `1px solid ${isUser ? archerTheme.borderStrong : archerTheme.border}`,
          color: archerTheme.foreground,
          fontFamily: font,
          fontSize: 15,
          lineHeight: 1.5,
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function RunReceiptMock({ expanded, highlight }: { expanded: boolean; highlight: boolean }) {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: "clamp" });
  const tools = [
    { name: "Stock token chart", source: "Archer", ms: "420 ms" },
    { name: "Coin price lookup", source: "CoinGecko", ms: "380 ms" },
    { name: "Portfolio snapshot", source: "Robinhood Trading", ms: "510 ms" },
  ];

  return (
    <div style={{ fontFamily: font }}>
      <ChatBubble role="user">Show me AAPL chart and latest price</ChatBubble>
      <ChatBubble role="assistant">AAPL is around $227. Chart pulled from the Stock Token feed.</ChatBubble>
      <Glow active={highlight}>
        <div
          style={{
            opacity,
            marginTop: 6,
            maxWidth: 560,
            borderRadius: 12,
            border: `1px solid ${archerTheme.border}`,
            background: archerTheme.surface2,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "10px 14px",
              fontSize: 12,
              fontWeight: 600,
              color: archerTheme.foreground,
            }}
          >
            <span style={{ color: archerTheme.primary }}>⚙</span>
            <span style={{ flex: 1 }}>3 tools · 3 succeeded</span>
            <span style={{ color: archerTheme.muted, fontVariantNumeric: "tabular-nums" }}>1.2 s</span>
            <span style={{ transform: expanded ? "rotate(180deg)" : "none", color: archerTheme.muted }}>▾</span>
          </div>
          {expanded
            ? tools.map((tool) => (
                <div
                  key={tool.name}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "8px 14px",
                    borderTop: `1px solid ${archerTheme.border}`,
                    fontSize: 13,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{tool.name}</div>
                    <div style={{ color: archerTheme.muted, fontSize: 11, marginTop: 2 }}>{tool.source}</div>
                  </div>
                  <div style={{ color: archerTheme.muted, fontSize: 11, whiteSpace: "nowrap" }}>
                    {tool.ms} <span style={{ color: archerTheme.primary }}>✓</span>
                  </div>
                </div>
              ))
            : null}
        </div>
      </Glow>
    </div>
  );
}

export function ConnectionUsageMock({ highlightKey }: { highlightKey: string | null }) {
  const cards = [
    {
      key: "robinhood",
      name: "Robinhood Trading",
      status: "Ready",
      usage: "12 runs · 28 calls · 96% success",
      detail: "Top: portfolio snapshot · 2h ago",
    },
    {
      key: "coingecko",
      name: "CoinGecko",
      status: "Ready",
      usage: "8 runs · 14 calls · 100% success",
      detail: "Top: coin price · 5h ago",
    },
    {
      key: "dune",
      name: "Dune Analytics",
      status: "Not configured",
      usage: null,
      detail: "No agent usage this week",
    },
  ];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, fontFamily: font }}>
      {cards.map((card) => {
        const lit = highlightKey === card.key;
        return (
          <Glow key={card.key} active={lit}>
            <div
              style={{
                borderRadius: 14,
                border: `1px solid ${lit ? archerTheme.borderStrong : archerTheme.border}`,
                background: archerTheme.card,
                padding: 14,
                minHeight: 168,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                <strong style={{ fontSize: 14, color: archerTheme.foreground }}>{card.name}</strong>
                <span
                  style={{
                    fontSize: 10,
                    padding: "3px 7px",
                    borderRadius: 999,
                    background: archerTheme.primarySoft,
                    color: archerTheme.primary,
                    whiteSpace: "nowrap",
                  }}
                >
                  {card.status}
                </span>
              </div>
              <p style={{ margin: "0 0 10px", color: archerTheme.muted, fontSize: 12, lineHeight: 1.4 }}>
                Reviewed read tools. Explicit boundaries.
              </p>
              <p
                style={{
                  margin: 0,
                  padding: "8px 9px",
                  borderRadius: 10,
                  background: "rgba(255,255,255,0.03)",
                  color: card.usage ? archerTheme.foreground : archerTheme.muted,
                  fontSize: 11,
                  lineHeight: 1.45,
                }}
              >
                {card.usage ? (
                  <>
                    {card.usage}
                    <br />
                    {card.detail}
                  </>
                ) : (
                  card.detail
                )}
              </p>
            </div>
          </Glow>
        );
      })}
    </div>
  );
}

export function TodoPageMock({ highlight, checkedCount }: { highlight: boolean; checkedCount: number }) {
  const tasks = ["Check ETH price", "Scan momentum breakouts", "Review connection usage"];

  return (
    <div style={{ fontFamily: font, maxWidth: 560 }}>
      <div style={{ color: archerTheme.primary, fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase" }}>
        Workspace
      </div>
      <div style={{ color: archerTheme.foreground, fontSize: 28, fontWeight: 700, margin: "6px 0 14px" }}>To-do</div>
      <Glow active={highlight}>
        <div
          style={{
            borderRadius: 14,
            border: `1px solid ${archerTheme.border}`,
            background: archerTheme.card,
            padding: 12,
          }}
        >
          {tasks.map((title, index) => {
            const done = index < checkedCount;
            return (
              <div
                key={title}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "9px 8px",
                  borderBottom: index < tasks.length - 1 ? `1px solid ${archerTheme.border}` : "none",
                  color: done ? archerTheme.muted : archerTheme.foreground,
                  textDecoration: done ? "line-through" : "none",
                  fontSize: 15,
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 5,
                    border: `1px solid ${done ? archerTheme.primary : archerTheme.border}`,
                    background: done ? archerTheme.primarySoft : "transparent",
                    color: archerTheme.primary,
                    fontSize: 10,
                    display: "grid",
                    placeItems: "center",
                  }}
                >
                  {done ? "✓" : ""}
                </span>
                {title}
              </div>
            );
          })}
        </div>
      </Glow>
    </div>
  );
}

export function ChatControlsMock({ showActions }: { showActions: boolean }) {
  return (
    <div style={{ fontFamily: font }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8, marginBottom: 14 }}>
        <ChatBubble role="user">Compare NVDA vs AMD for a swing this week</ChatBubble>
        {showActions ? (
          <div style={{ display: "flex", gap: 8, marginRight: 4 }}>
            {["Edit", "Resend"].map((label) => (
              <span
                key={label}
                style={{
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: `1px solid ${archerTheme.borderStrong}`,
                  background: archerTheme.primarySoft,
                  color: archerTheme.primary,
                  fontSize: 12,
                  fontWeight: 600,
                  boxShadow: `0 0 20px ${archerTheme.primaryGlow}`,
                }}
              >
                {label}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <ChatBubble role="assistant">NVDA has stronger momentum. AMD is the cheaper beta. Chart either?</ChatBubble>
    </div>
  );
}
