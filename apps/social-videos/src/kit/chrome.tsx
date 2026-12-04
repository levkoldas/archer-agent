import type { ReactNode } from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { archerTheme } from "../theme";
import { spaceGrotesk } from "../fonts";

export function Fit({ children, maxWidth = "100%" }: { children: ReactNode; maxWidth?: number | string }) {
  return (
    <div
      style={{
        width: "100%",
        maxWidth,
        minWidth: 0,
        display: "flex",
        justifyContent: "center",
      }}
    >
      <div style={{ width: "100%", minWidth: 0 }}>{children}</div>
    </div>
  );
}

export function BrowserFrame({
  children,
  title = "Archer Agent",
  delay = 0,
}: {
  children: ReactNode;
  title?: string;
  delay?: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - delay, fps, config: { damping: 18, stiffness: 90 } });
  const opacity = interpolate(frame - delay, [0, 12], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const y = interpolate(enter, [0, 1], [28, 0]);

  return (
    <div
      style={{
        opacity,
        transform: `translateY(${y}px)`,
        width: "100%",
        maxWidth: "100%",
        borderRadius: 18,
        overflow: "hidden",
        border: `1px solid ${archerTheme.border}`,
        background: archerTheme.bgElevated,
        boxShadow: "0 32px 90px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.04)",
        fontFamily: spaceGrotesk,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "12px 16px",
          borderBottom: `1px solid ${archerTheme.border}`,
          background: "rgba(255,255,255,0.02)",
        }}
      >
        <span style={{ width: 9, height: 9, borderRadius: 999, background: "#ff5f57" }} />
        <span style={{ width: 9, height: 9, borderRadius: 999, background: "#febc2e" }} />
        <span style={{ width: 9, height: 9, borderRadius: 999, background: "#28c840" }} />
        <span style={{ marginLeft: 10, color: archerTheme.muted, fontSize: 12 }}>{title}</span>
      </div>
      <div style={{ padding: 20 }}>{children}</div>
    </div>
  );
}

export function Glow({ children, active }: { children: ReactNode; active: boolean }) {
  const frame = useCurrentFrame();
  const pulse = active ? interpolate(Math.sin(frame / 9), [-1, 1], [0.28, 0.7]) : 0;

  return (
    <div
      style={{
        borderRadius: 14,
        boxShadow: active
          ? `0 0 0 1px ${archerTheme.borderStrong}, 0 0 ${28 + pulse * 20}px ${archerTheme.primaryGlow}`
          : undefined,
      }}
    >
      {children}
    </div>
  );
}
