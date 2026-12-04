import { AbsoluteFill, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { fade } from "@remotion/transitions/fade";
import { slide } from "@remotion/transitions/slide";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { FPS, archerTheme, SAFE } from "../theme";
import { spaceGrotesk } from "../fonts";
import { MusicBed, VideoShell } from "../kit/shell";
import { CopyBlock, Eyebrow, SlideDots } from "../kit/layouts";

const ODDYSEY_GREEN = "#00e676";
const ODDYSEY_GLOW = "rgba(0, 230, 118, 0.28)";

const SLIDE_FRAMES = {
  reveal: 8 * FPS,
  partnership: 11 * FPS,
  pillars: 11 * FPS,
  outro: 75,
} as const;

const TRANSITION = 18;
const SLIDE_COUNT = 4;

export const oddyseyPartnershipDuration =
  SLIDE_FRAMES.reveal +
  SLIDE_FRAMES.partnership +
  SLIDE_FRAMES.pillars +
  SLIDE_FRAMES.outro -
  TRANSITION * 3;

const COLLAB = [
  {
    value: "Connections",
    label: "Oddysey as a curated Archer source",
  },
  {
    value: "Receipts",
    label: "Every agent action, visible end to end",
  },
  {
    value: "Launch",
    label: "Joint integration coming soon",
  },
] as const;

function LogoMark({ src, size, glow }: { src: string; size: number; glow: string }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.18,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(0, 0, 0, 0.35)",
        border: `1px solid ${glow}`,
        boxShadow: `0 0 48px ${glow}`,
      }}
    >
      <Img src={src} style={{ width: size * 0.78, height: size * 0.78, objectFit: "contain" }} />
    </div>
  );
}

function RevealSlide() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const archerEnter = spring({ frame: frame - 8, fps, config: { damping: 200 } });
  const oddyseyEnter = spring({ frame: frame - 16, fps, config: { damping: 200 } });
  const xEnter = spring({ frame: frame - 28, fps, config: { damping: 200 } });
  const copyOpacity = interpolate(frame, [42, 58], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <VideoShell background="void" music={false} hideCornerLogo>
      <AbsoluteFill
        style={{
          justifyContent: "center",
          alignItems: "center",
          fontFamily: spaceGrotesk,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 36 }}>
          <div style={{ transform: `translateX(${(1 - archerEnter) * -80}px)`, opacity: archerEnter }}>
            <LogoMark src={staticFile("archer-mark.png")} size={148} glow={archerTheme.primaryGlow} />
          </div>
          <div
            style={{
              color: archerTheme.muted,
              fontSize: 44,
              fontWeight: 300,
              opacity: xEnter,
              transform: `scale(${0.7 + xEnter * 0.3})`,
            }}
          >
            ×
          </div>
          <div style={{ transform: `translateX(${(1 - oddyseyEnter) * 80}px)`, opacity: oddyseyEnter }}>
            <LogoMark src={staticFile("oddysey-mark.jpg")} size={148} glow={ODDYSEY_GLOW} />
          </div>
        </div>
        <div style={{ textAlign: "center", marginTop: 40, opacity: copyOpacity }}>
          <Eyebrow>Coming soon</Eyebrow>
          <div
            style={{
              color: archerTheme.foreground,
              fontSize: 58,
              fontWeight: 700,
              letterSpacing: "-0.03em",
              marginTop: 4,
            }}
          >
            Archer × Oddysey
          </div>
          <div style={{ color: archerTheme.muted, fontSize: 22, marginTop: 12 }}>
            An upcoming agent partnership
          </div>
        </div>
      </AbsoluteFill>
      <SlideDots index={0} total={SLIDE_COUNT} />
    </VideoShell>
  );
}

function CollabCard() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - 12, fps, config: { damping: 200 } });

  const items = [
    "Curated Oddysey connection inside Archer",
    "Policy-safe agent spend + trading side effects",
    "Run receipts across every tool and rail",
  ];

  return (
    <div
      style={{
        width: "100%",
        padding: "28px 32px",
        borderRadius: 20,
        border: `1px solid ${archerTheme.borderStrong}`,
        background: archerTheme.card,
        fontFamily: spaceGrotesk,
        transform: `translateY(${(1 - enter) * 24}px)`,
        opacity: enter,
        boxShadow: `0 0 80px ${ODDYSEY_GLOW}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 28, marginBottom: 28 }}>
        <LogoMark src={staticFile("archer-mark.png")} size={88} glow={archerTheme.primaryGlow} />
        <span style={{ color: archerTheme.muted, fontSize: 28 }}>+</span>
        <LogoMark src={staticFile("oddysey-mark.jpg")} size={88} glow={ODDYSEY_GLOW} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {items.map((item, index) => {
          const row = spring({ frame: frame - (22 + index * 8), fps, config: { damping: 200 } });
          return (
            <div
              key={item}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                opacity: row,
                transform: `translateX(${(1 - row) * 16}px)`,
              }}
            >
              <div
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 99,
                  background: index === 0 ? archerTheme.primary : index === 1 ? ODDYSEY_GREEN : archerTheme.accent,
                  flexShrink: 0,
                }}
              />
              <div style={{ color: archerTheme.foreground, fontSize: 19, lineHeight: 1.35 }}>{item}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PartnershipSlide() {
  return (
    <VideoShell background="mesh" music={false} hideCornerLogo>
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
        <div style={{ flex: "0 0 42%", minWidth: 0 }}>
          <CopyBlock
            eyebrow="Partnership"
            title="Trading desk meets agent rails"
            subtitle="Archer brings the trading agent, run receipts, and curated connections. Oddysey brings agent spend infrastructure. Together: one workflow for research, execution, and onchain action."
            titleSize={50}
          />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <CollabCard />
        </div>
      </div>
      <SlideDots index={1} total={SLIDE_COUNT} />
    </VideoShell>
  );
}

function PillarsSlide() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  return (
    <VideoShell background="grid" music={false} hideCornerLogo>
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
        <CopyBlock
          eyebrow="What we're building"
          title="One agent stack. Two strengths."
          subtitle=""
          titleSize={64}
        />
        <div style={{ display: "flex", gap: 18, marginTop: 48 }}>
          {COLLAB.map((stat, index) => {
            const enter = spring({
              frame: frame - (18 + index * 8),
              fps,
              config: { damping: 14, stiffness: 110 },
            });
            const accent = index === 0 ? archerTheme.primary : index === 1 ? ODDYSEY_GREEN : archerTheme.accent;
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
                <div style={{ color: accent, fontSize: 40, fontWeight: 700, letterSpacing: "-0.04em" }}>
                  {stat.value}
                </div>
                <div style={{ color: archerTheme.muted, fontSize: 15, marginTop: 6, lineHeight: 1.4 }}>
                  {stat.label}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <SlideDots index={2} total={SLIDE_COUNT} />
    </VideoShell>
  );
}

function OutroSlide() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - 10, fps, config: { damping: 200 } });
  const copyOpacity = interpolate(frame, [18, 34], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <VideoShell background="spotlight" music={false} hideCornerLogo>
      <AbsoluteFill
        style={{
          justifyContent: "center",
          alignItems: "center",
          fontFamily: spaceGrotesk,
          gap: 28,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 32,
            transform: `scale(${0.88 + enter * 0.12})`,
            opacity: enter,
          }}
        >
          <LogoMark src={staticFile("archer-mark.png")} size={112} glow={archerTheme.primaryGlow} />
          <span style={{ color: archerTheme.muted, fontSize: 36, fontWeight: 300 }}>×</span>
          <LogoMark src={staticFile("oddysey-mark.jpg")} size={112} glow={ODDYSEY_GLOW} />
        </div>
        <div style={{ textAlign: "center", opacity: copyOpacity }}>
          <div
            style={{
              color: archerTheme.foreground,
              fontSize: 48,
              fontWeight: 700,
              letterSpacing: "-0.03em",
            }}
          >
            Archer × Oddysey
          </div>
          <div style={{ color: archerTheme.primary, fontSize: 20, fontWeight: 600, marginTop: 14, letterSpacing: "0.08em" }}>
            COMING SOON
          </div>
          <div style={{ color: archerTheme.muted, fontSize: 20, marginTop: 10 }}>
            One agent stack. Built together.
          </div>
        </div>
      </AbsoluteFill>
      <SlideDots index={3} total={SLIDE_COUNT} />
    </VideoShell>
  );
}

export function OddyseyPartnership() {
  return (
    <AbsoluteFill>
      <MusicBed volume={0.16} />
      <TransitionSeries>
        <TransitionSeries.Sequence durationInFrames={SLIDE_FRAMES.reveal}>
          <RevealSlide />
        </TransitionSeries.Sequence>
        <TransitionSeries.Transition presentation={fade()} timing={linearTiming({ durationInFrames: TRANSITION })} />
        <TransitionSeries.Sequence durationInFrames={SLIDE_FRAMES.partnership}>
          <PartnershipSlide />
        </TransitionSeries.Sequence>
        <TransitionSeries.Transition
          presentation={slide({ direction: "from-right" })}
          timing={linearTiming({ durationInFrames: TRANSITION })}
        />
        <TransitionSeries.Sequence durationInFrames={SLIDE_FRAMES.pillars}>
          <PillarsSlide />
        </TransitionSeries.Sequence>
        <TransitionSeries.Transition presentation={fade()} timing={linearTiming({ durationInFrames: TRANSITION })} />
        <TransitionSeries.Sequence durationInFrames={SLIDE_FRAMES.outro}>
          <OutroSlide />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
}
