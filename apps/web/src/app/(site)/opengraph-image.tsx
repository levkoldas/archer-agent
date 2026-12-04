import { ImageResponse } from "next/og";

export const alt = "Archer Agent: Agentic execution on Robinhood Chain";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        width: "100%",
        height: "100%",
        padding: "72px",
        flexDirection: "column",
        justifyContent: "space-between",
        background:
          "radial-gradient(circle at 82% 18%, rgba(40, 255, 125, 0.18), transparent 34%), #09100d",
        color: "#f7faf8",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "18px", fontSize: 30, fontWeight: 700 }}>
        <div
          style={{
            display: "flex",
            width: 46,
            height: 46,
            alignItems: "center",
            justifyContent: "center",
            border: "1px solid rgba(255,255,255,.18)",
            borderRadius: 12,
            background: "#050806",
            color: "#57f58d",
          }}
        >
          A
        </div>
        ARCHER AGENT
      </div>
      <div style={{ display: "flex", maxWidth: 980, flexDirection: "column", gap: "22px" }}>
        <div style={{ display: "flex", color: "#57f58d", fontSize: 24, letterSpacing: "0.12em" }}>
          ROBINHOOD CHAIN
        </div>
        <div style={{ display: "flex", fontSize: 76, fontWeight: 650, letterSpacing: "-0.055em", lineHeight: 0.98 }}>
          Agentic execution.
          <br />
          Built into your trading flow.
        </div>
        <div style={{ display: "flex", color: "rgba(247,250,248,.65)", fontSize: 28 }}>
          No wallet needed. Seamless in-app AI trading tools.
        </div>
      </div>
    </div>,
    size,
  );
}
