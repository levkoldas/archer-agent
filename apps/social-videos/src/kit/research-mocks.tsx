import { interpolate, useCurrentFrame } from "remotion";
import { archerTheme } from "../theme";
import { spaceGrotesk } from "../fonts";
import { Glow } from "./chrome";

const font = spaceGrotesk;

function Badge({ children, tone = "ok" }: { children: string; tone?: "ok" | "muted" }) {
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: "4px 8px",
        borderRadius: 999,
        background: tone === "ok" ? archerTheme.primarySoft : "rgba(255,255,255,0.08)",
        color: tone === "ok" ? archerTheme.primary : archerTheme.muted,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
}

function PriceCard({
  label,
  value,
  detail,
  accent,
}: {
  label: string;
  value: string;
  detail: string;
  accent: boolean;
}) {
  return (
    <div
      style={{
        flex: 1,
        padding: "12px 14px",
        borderRadius: 12,
        border: `1px solid ${accent ? archerTheme.borderStrong : archerTheme.border}`,
        background: accent ? "rgba(94,228,160,0.06)" : archerTheme.surface2,
      }}
    >
      <div style={{ color: archerTheme.muted, fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase" }}>
        {label}
      </div>
      <div style={{ color: archerTheme.foreground, fontSize: 22, fontWeight: 700, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
        {value}
      </div>
      <div style={{ color: archerTheme.muted, fontSize: 11, marginTop: 4 }}>{detail}</div>
    </div>
  );
}

const OVERVIEW_METRICS = [
  { label: "Revenue (TTM)", value: "$416B", context: "FY2025 · SEC facts" },
  { label: "Gross profit", value: "$195B", context: "Gross margin 46.9%" },
  { label: "Operating income", value: "$131B", context: "Op. margin 31.5%" },
  { label: "Net income", value: "$99.8B", context: "Common shareholders" },
  { label: "Free cash flow", value: "$109B", context: "OCF − capex" },
  { label: "Net debt", value: "$51.2B", context: "Total debt − cash" },
];

export function ResearchOverviewMock({ highlight = false }: { highlight?: boolean }) {
  return (
    <div style={{ fontFamily: font }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
        <div
          style={{
            width: 40,
            height: 40,
            borderRadius: 12,
            background: archerTheme.primarySoft,
            color: archerTheme.primary,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontWeight: 700,
            fontSize: 14,
          }}
        >
          AA
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: archerTheme.foreground, fontSize: 18, fontWeight: 700 }}>Apple Inc.</div>
          <div style={{ color: archerTheme.muted, fontSize: 12 }}>AAPL · NASDAQ · common stock</div>
        </div>
        <Badge>Full coverage</Badge>
        <Badge tone="muted">Identity locked</Badge>
      </div>
      <div style={{ display: "flex", gap: 10, marginBottom: 14 }}>
        <PriceCard label="RHJ raw underlier" value="$227.14" detail="As of 29 Aug 2026 · 09:41 UTC" accent />
        <PriceCard label="DEX token market" value="$226.80" detail="−0.15% vs RHJ token · liq $48.2M" accent={false} />
      </div>
      <Glow active={highlight}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
          {OVERVIEW_METRICS.map((metric) => (
            <div
              key={metric.label}
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                border: `1px solid ${archerTheme.border}`,
                background: archerTheme.card,
              }}
            >
              <div style={{ color: archerTheme.muted, fontSize: 10, letterSpacing: "0.06em", textTransform: "uppercase" }}>
                {metric.label}
              </div>
              <div style={{ color: archerTheme.foreground, fontSize: 18, fontWeight: 700, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
                {metric.value}
              </div>
              <div style={{ color: archerTheme.muted, fontSize: 10, marginTop: 3 }}>{metric.context}</div>
            </div>
          ))}
        </div>
      </Glow>
      <div style={{ display: "flex", gap: 14, marginTop: 14, color: archerTheme.muted, fontSize: 12 }}>
        {["Overview", "Financials", "Filings & events", "Valuation", "Peers", "Notes"].map((tab, index) => (
          <span key={tab} style={{ color: index === 0 ? archerTheme.primary : archerTheme.muted, fontWeight: index === 0 ? 600 : 500 }}>
            {tab}
          </span>
        ))}
      </div>
    </div>
  );
}

const PERIODS = ["Q2'26", "Q1'26", "Q4'25", "Q3'25"] as const;
const ROWS = [
  { metric: "Revenue", values: ["$94.0B", "$95.4B", "$124.3B", "$85.8B"] },
  { metric: "Gross profit", values: ["$43.7B", "$44.9B", "$58.3B", "$39.7B"] },
  { metric: "Operating income", values: ["$29.6B", "$30.6B", "$42.8B", "$25.4B"] },
  { metric: "Net income", values: ["$23.4B", "$24.8B", "$36.3B", "$21.5B"] },
  { metric: "Free cash flow", values: ["$24.1B", "$27.0B", "$29.8B", "$20.6B"] },
] as const;

export function ResearchFinancialsMock({ showProvenance = false }: { showProvenance?: boolean }) {
  const frame = useCurrentFrame();
  const pop = interpolate(frame, [70, 90], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <div style={{ fontFamily: font }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 12 }}>
        <div>
          <div style={{ color: archerTheme.foreground, fontSize: 15, fontWeight: 700 }}>Normalized analytical financials</div>
          <div style={{ color: archerTheme.muted, fontSize: 11, marginTop: 2 }}>SEC XBRL observations · not a reprint of the audited filing</div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {["income", "balance", "cash flow"].map((tab, index) => (
            <span
              key={tab}
              style={{
                fontSize: 11,
                padding: "5px 9px",
                borderRadius: 8,
                border: `1px solid ${index === 0 ? archerTheme.borderStrong : archerTheme.border}`,
                background: index === 0 ? archerTheme.primarySoft : "transparent",
                color: index === 0 ? archerTheme.primary : archerTheme.muted,
              }}
            >
              {tab}
            </span>
          ))}
        </div>
      </div>
      <div style={{ position: "relative", borderRadius: 12, border: `1px solid ${archerTheme.border}`, overflow: "hidden" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "right", fontSize: 13 }}>
          <thead>
            <tr style={{ background: "rgba(255,255,255,0.03)", color: archerTheme.muted, fontSize: 11 }}>
              <th style={{ textAlign: "left", padding: "10px 12px", fontWeight: 500 }}>Metric</th>
              {PERIODS.map((period) => (
                <th key={period} style={{ padding: "10px 12px", fontWeight: 500 }}>
                  {period}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row, rowIndex) => (
              <tr key={row.metric} style={{ borderTop: `1px solid ${archerTheme.border}` }}>
                <th style={{ textAlign: "left", padding: "10px 12px", fontWeight: 600, color: archerTheme.foreground }}>{row.metric}</th>
                {row.values.map((value, colIndex) => {
                  const hot = showProvenance && rowIndex === 0 && colIndex === 0;
                  return (
                    <td
                      key={`${row.metric}-${colIndex}`}
                      style={{
                        padding: "10px 12px",
                        color: hot ? archerTheme.primary : archerTheme.foreground,
                        fontVariantNumeric: "tabular-nums",
                        fontWeight: hot ? 700 : 500,
                        background: hot ? "rgba(94,228,160,0.08)" : undefined,
                      }}
                    >
                      {value}
                      {hot ? <sup style={{ color: archerTheme.primary, marginLeft: 3 }}>D</sup> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {showProvenance ? (
          <div
            style={{
              position: "absolute",
              top: 52,
              left: 168,
              width: 280,
              padding: 14,
              borderRadius: 12,
              border: `1px solid ${archerTheme.borderStrong}`,
              background: archerTheme.bgElevated,
              opacity: pop,
              transform: `translateY(${(1 - pop) * 8}px)`,
              boxShadow: "0 18px 40px rgba(0,0,0,0.45)",
              textAlign: "left",
            }}
          >
            <div style={{ color: archerTheme.foreground, fontSize: 12, fontWeight: 700 }}>Cell provenance</div>
            <dl style={{ margin: "8px 0 0", color: archerTheme.muted, fontSize: 11, lineHeight: 1.55 }}>
              <div>Period · 2026-03-29 → 2026-06-27</div>
              <div>Derivation · direct</div>
              <div>Filed · 1 Aug 2026</div>
              <div>Accession · 0000320193-26-000066</div>
              <div>Confidence · 97%</div>
            </dl>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const FILINGS = [
  { type: "10-Q", title: "Quarterly report", date: "1 Aug 2026", accession: "0000320193-26-000066", hot: true },
  { type: "8-K", title: "Results of operations", date: "31 Jul 2026", accession: "0000320193-26-000064", hot: false },
  { type: "10-Q", title: "Quarterly report", date: "2 May 2026", accession: "0000320193-26-000051", hot: false },
  { type: "10-K", title: "Annual report", date: "1 Nov 2025", accession: "0000320193-25-000105", hot: false },
];

export function ResearchFilingsMock({ highlight = false }: { highlight?: boolean }) {
  return (
    <div style={{ fontFamily: font }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12 }}>
        <div>
          <div style={{ color: archerTheme.foreground, fontSize: 15, fontWeight: 700 }}>Filings & events</div>
          <div style={{ color: archerTheme.muted, fontSize: 11, marginTop: 2 }}>SEC submissions · sanitized full text indexed locally</div>
        </div>
        <span style={{ color: archerTheme.muted, fontSize: 11 }}>Apple Inc. · CIK 0000320193</span>
      </div>
      <Glow active={highlight}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {FILINGS.map((filing) => (
            <div
              key={filing.accession}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "12px 14px",
                borderRadius: 12,
                border: `1px solid ${filing.hot ? archerTheme.borderStrong : archerTheme.border}`,
                background: filing.hot ? "rgba(94,228,160,0.07)" : archerTheme.card,
              }}
            >
              <span
                style={{
                  minWidth: 48,
                  textAlign: "center",
                  fontSize: 12,
                  fontWeight: 700,
                  color: filing.hot ? archerTheme.primary : archerTheme.foreground,
                }}
              >
                {filing.type}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ color: archerTheme.foreground, fontSize: 14, fontWeight: 600 }}>{filing.title}</div>
                <div style={{ color: archerTheme.muted, fontSize: 11, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>
                  {filing.accession}
                </div>
              </div>
              <div style={{ color: archerTheme.muted, fontSize: 12 }}>{filing.date}</div>
            </div>
          ))}
        </div>
      </Glow>
    </div>
  );
}
