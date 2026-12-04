import type { ReactNode } from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { archerTheme, SAFE } from "../theme";
import { spaceGrotesk } from "../fonts";
import { BrowserFrame, Fit } from "./chrome";

export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        color: archerTheme.primary,
        fontFamily: spaceGrotesk,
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

export function CopyBlock({
  eyebrow,
  title,
  subtitle,
  delay = 0,
  titleSize = 56,
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  delay?: number;
  titleSize?: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = spring({ frame: frame - delay, fps, config: { damping: 200 } });
  const y = interpolate(progress, [0, 1], [28, 0]);
  const opacity = interpolate(frame - delay, [0, 10], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <div style={{ fontFamily: spaceGrotesk, opacity, transform: `translateY(${y}px)` }}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <div
        style={{
          color: archerTheme.foreground,
          fontSize: titleSize,
          fontWeight: 700,
          lineHeight: 1.05,
          letterSpacing: "-0.03em",
        }}
      >
        {title}
      </div>
      {subtitle ? (
        <div style={{ color: archerTheme.muted, fontSize: 22, lineHeight: 1.45, marginTop: 14, maxWidth: 640 }}>
          {subtitle}
        </div>
      ) : null}
    </div>
  );
}

export function SplitLayout({
  eyebrow,
  title,
  subtitle,
  url,
  children,
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  url: string;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 48,
        height: "100%",
        padding: `${SAFE.top + 36}px 228px ${SAFE.bottom + 24}px ${SAFE.left + 24}px`,
        boxSizing: "border-box",
      }}
    >
      <div style={{ flex: "0 0 38%", minWidth: 0 }}>
        <CopyBlock eyebrow={eyebrow} title={title} subtitle={subtitle} titleSize={52} />
      </div>
      <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center" }}>
        <Fit>
          <BrowserFrame title={url} delay={8}>
            {children}
          </BrowserFrame>
        </Fit>
      </div>
    </div>
  );
}

export function CloseupLayout({
  caption,
  url,
  children,
}: {
  caption: string;
  url: string;
  children: ReactNode;
}) {
  const frame = useCurrentFrame();
  const capOpacity = interpolate(frame, [18, 36], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <div
      style={{
        height: "100%",
        position: "relative",
        boxSizing: "border-box",
        padding: `${SAFE.top + 52}px 240px 88px ${SAFE.left + 24}px`,
      }}
    >
      <div style={{ height: "100%", display: "flex", alignItems: "center" }}>
        <Fit>
          <BrowserFrame title={url} delay={4}>
            {children}
          </BrowserFrame>
        </Fit>
      </div>
      <div
        style={{
          position: "absolute",
          left: SAFE.left + 24,
          bottom: SAFE.bottom + 8,
          opacity: capOpacity,
          color: archerTheme.foreground,
          fontFamily: spaceGrotesk,
          fontSize: 22,
          fontWeight: 600,
          letterSpacing: "-0.02em",
        }}
      >
        {caption}
      </div>
    </div>
  );
}

export function BillboardLayout({
  eyebrow,
  title,
  stats,
}: {
  eyebrow: string;
  title: string;
  stats: Array<{ value: string; label: string }>;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: `${SAFE.top + 40}px 228px ${SAFE.bottom + 24}px ${SAFE.left + 24}px`,
        boxSizing: "border-box",
        fontFamily: spaceGrotesk,
      }}
    >
      <CopyBlock eyebrow={eyebrow} title={title} subtitle="" titleSize={68} />
      <div style={{ display: "flex", gap: 18, marginTop: 48 }}>
        {stats.map((stat, index) => {
          const enter = spring({
            frame: frame - (18 + index * 8),
            fps,
            config: { damping: 14, stiffness: 110 },
          });
          return (
            <div
              key={stat.label}
              style={{
                flex: 1,
                minWidth: 0,
                padding: "22px 24px",
                borderRadius: 16,
                border: `1px solid ${archerTheme.border}`,
                background: archerTheme.card,
                transform: `translateY(${(1 - enter) * 24}px)`,
                opacity: enter,
              }}
            >
              <div style={{ color: archerTheme.primary, fontSize: 40, fontWeight: 700, letterSpacing: "-0.04em" }}>
                {stat.value}
              </div>
              <div style={{ color: archerTheme.muted, fontSize: 15, marginTop: 6 }}>{stat.label}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function KineticLayout({
  lines,
  url,
  children,
}: {
  lines: string[];
  url: string;
  children: ReactNode;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const productAt = 90;
  const showProduct = frame >= productAt - 8;
  const productEnter = spring({ frame: frame - productAt, fps, config: { damping: 16, stiffness: 90 } });

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        alignItems: "center",
        gap: 40,
        padding: `${SAFE.top + 36}px 228px ${SAFE.bottom + 24}px ${SAFE.left + 24}px`,
        boxSizing: "border-box",
        fontFamily: spaceGrotesk,
      }}
    >
      <div style={{ flex: "0 0 42%", minWidth: 0 }}>
        {lines.map((line, index) => {
          const enter = spring({
            frame: frame - index * 14,
            fps,
            config: { damping: 200 },
          });
          return (
            <div
              key={line}
              style={{
                color: index === lines.length - 1 ? archerTheme.primary : archerTheme.foreground,
                fontSize: index === 0 ? 22 : 54,
                fontWeight: index === 0 ? 600 : 700,
                letterSpacing: index === 0 ? "0.12em" : "-0.03em",
                textTransform: index === 0 ? "uppercase" : "none",
                lineHeight: 1.12,
                marginBottom: 10,
                opacity: enter,
                transform: `translateY(${(1 - enter) * 22}px)`,
              }}
            >
              {line}
            </div>
          );
        })}
      </div>
      <div style={{ flex: 1, minWidth: 0, opacity: showProduct ? productEnter : 0 }}>
        <Fit>
          <BrowserFrame title={url} delay={0}>
            {children}
          </BrowserFrame>
        </Fit>
      </div>
    </div>
  );
}

export function SlideDots({ index, total }: { index: number; total: number }) {
  return (
    <div
      style={{
        position: "absolute",
        right: SAFE.right,
        bottom: SAFE.bottom,
        zIndex: 40,
        display: "flex",
        alignItems: "center",
        gap: 8,
        pointerEvents: "none",
      }}
    >
      {Array.from({ length: total }, (_, i) => {
        const active = i === index;
        return (
          <div
            key={i}
            style={{
              width: active ? 28 : 8,
              height: 8,
              borderRadius: 99,
              background: active ? archerTheme.primary : "rgba(255, 255, 255, 0.28)",
            }}
          />
        );
      })}
    </div>
  );
}
