import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { archerTheme, type BackgroundKind } from "../theme";

export type { BackgroundKind };

export function SceneBackground({ kind = "mesh" }: { kind?: BackgroundKind }) {
  const frame = useCurrentFrame();
  const pulse = interpolate(Math.sin(frame / 38), [-1, 1], [0.08, 0.18]);

  switch (kind) {
    case "void":
      return <AbsoluteFill style={{ background: archerTheme.bgDeep }} />;
    case "spotlight":
      return (
        <AbsoluteFill
          style={{
            background: `
              radial-gradient(900px 640px at 70% 42%, ${archerTheme.primaryGlow} 0%, transparent 58%),
              linear-gradient(180deg, ${archerTheme.bg} 0%, ${archerTheme.bgDeep} 100%)
            `,
          }}
        />
      );
    case "bands":
      return (
        <AbsoluteFill
          style={{
            background: `
              repeating-linear-gradient(90deg, transparent 0 72px, rgba(94,228,160,0.025) 72px 73px),
              radial-gradient(1000px 500px at 18% 0%, rgba(228,193,94,0.08), transparent 55%),
              linear-gradient(180deg, ${archerTheme.bg} 0%, ${archerTheme.bgDeep} 100%)
            `,
          }}
        />
      );
    case "grid":
      return (
        <AbsoluteFill style={{ background: `linear-gradient(180deg, ${archerTheme.bg} 0%, ${archerTheme.bgDeep} 100%)` }}>
          <div
            style={{
              position: "absolute",
              inset: 0,
              opacity: pulse + 0.06,
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px)",
              backgroundSize: "56px 56px",
              maskImage: "radial-gradient(circle at 50% 40%, black 30%, transparent 78%)",
            }}
          />
        </AbsoluteFill>
      );
    case "mesh":
      return (
        <AbsoluteFill
          style={{
            background: `
              radial-gradient(1100px 680px at 82% 12%, ${archerTheme.primaryGlow} 0%, transparent 60%),
              radial-gradient(800px 520px at 8% 88%, rgba(94,228,160,0.08) 0%, transparent 55%),
              linear-gradient(180deg, ${archerTheme.bg} 0%, ${archerTheme.bgDeep} 100%)
            `,
          }}
        >
          <div
            style={{
              position: "absolute",
              inset: 0,
              opacity: pulse,
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.028) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.028) 1px, transparent 1px)",
              backgroundSize: "64px 64px",
              maskImage: "radial-gradient(circle at center, black 18%, transparent 76%)",
            }}
          />
        </AbsoluteFill>
      );
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}
