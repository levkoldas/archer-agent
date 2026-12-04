import { AbsoluteFill, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { fade } from "@remotion/transitions/fade";
import { slide } from "@remotion/transitions/slide";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { archerTheme } from "../theme";
import { spaceGrotesk } from "../fonts";
import { MusicBed, VideoShell } from "../kit/shell";
import { CloseupLayout, KineticLayout, SplitLayout } from "../kit/layouts";
import { ChatControlsMock, ConnectionUsageMock, RunReceiptMock, TodoPageMock } from "../kit/product";
import { FEATURES } from "../kit/catalog";

const INTRO = 75;
const SEGMENT = 210;
const OUTRO = 75;
export const featureReelDuration = INTRO + SEGMENT * 4 + OUTRO;

function Intro() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - 18, fps, config: { damping: 200 } });

  return (
    <VideoShell background="void" music={false}>
      <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", gap: 22 }}>
        <Img
          src={staticFile("archer-mark.png")}
          style={{
            width: 128,
            height: 128,
            borderRadius: 20,
            transform: `scale(${0.86 + enter * 0.14})`,
            opacity: interpolate(frame, [6, 22], [0, 1], { extrapolateRight: "clamp" }),
          }}
        />
        <div
          style={{
            textAlign: "center",
            fontFamily: spaceGrotesk,
            opacity: interpolate(frame, [28, 48], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
          }}
        >
          <div style={{ color: archerTheme.foreground, fontSize: 56, fontWeight: 700, letterSpacing: "-0.03em" }}>
            What&apos;s new in Archer
          </div>
          <div style={{ color: archerTheme.muted, fontSize: 22, marginTop: 12 }}>
            Receipts · usage · to-do · edit & resend
          </div>
        </div>
      </AbsoluteFill>
    </VideoShell>
  );
}

function Outro() {
  const frame = useCurrentFrame();
  return (
    <VideoShell background="spotlight" music={false}>
      <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", gap: 16 }}>
        <Img src={staticFile("archer-wordmark.jpg")} style={{ width: 460, height: "auto" }} />
        <div
          style={{
            color: archerTheme.muted,
            fontFamily: spaceGrotesk,
            fontSize: 20,
            opacity: interpolate(frame, [8, 24], [0, 1], { extrapolateRight: "clamp" }),
          }}
        >
          Built for traders who want clarity
        </div>
      </AbsoluteFill>
    </VideoShell>
  );
}

function ReceiptSeg() {
  const frame = useCurrentFrame();
  const copy = FEATURES.receipt;
  return (
    <VideoShell background="spotlight" music={false}>
      <CloseupLayout caption={copy.caption} url={copy.url}>
        <RunReceiptMock expanded={frame > 70} highlight={frame > 45} />
      </CloseupLayout>
    </VideoShell>
  );
}

function ConnectionsSeg() {
  const copy = FEATURES.connections;
  const frame = useCurrentFrame();
  return (
    <VideoShell background="bands" music={false}>
      <SplitLayout eyebrow={copy.eyebrow} title={copy.title} subtitle={copy.subtitle} url={copy.url}>
        <ConnectionUsageMock highlightKey={frame > 50 ? "coingecko" : null} />
      </SplitLayout>
    </VideoShell>
  );
}

function TodosSeg() {
  const copy = FEATURES.todos;
  const frame = useCurrentFrame();
  return (
    <VideoShell background="grid" music={false}>
      <KineticLayout lines={copy.kinetic} url={copy.url}>
        <TodoPageMock highlight={frame > 100} checkedCount={frame > 130 ? 2 : 1} />
      </KineticLayout>
    </VideoShell>
  );
}

function ChatSeg() {
  const copy = FEATURES.chat;
  const frame = useCurrentFrame();
  return (
    <VideoShell background="mesh" music={false}>
      <CloseupLayout caption={copy.caption} url={copy.url}>
        <ChatControlsMock showActions={frame > 50} />
      </CloseupLayout>
    </VideoShell>
  );
}

export function ArcherFeatureReel() {
  return (
    <AbsoluteFill>
      <MusicBed bed="swell" volume={0.18} />
      <TransitionSeries>
      <TransitionSeries.Sequence durationInFrames={INTRO}>
        <Intro />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition presentation={fade()} timing={linearTiming({ durationInFrames: 16 })} />
      <TransitionSeries.Sequence durationInFrames={SEGMENT}>
        <ReceiptSeg />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition presentation={slide({ direction: "from-right" })} timing={linearTiming({ durationInFrames: 18 })} />
      <TransitionSeries.Sequence durationInFrames={SEGMENT}>
        <ConnectionsSeg />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition presentation={slide({ direction: "from-right" })} timing={linearTiming({ durationInFrames: 18 })} />
      <TransitionSeries.Sequence durationInFrames={SEGMENT}>
        <TodosSeg />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition presentation={slide({ direction: "from-right" })} timing={linearTiming({ durationInFrames: 18 })} />
      <TransitionSeries.Sequence durationInFrames={SEGMENT}>
        <ChatSeg />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition presentation={fade()} timing={linearTiming({ durationInFrames: 16 })} />
      <TransitionSeries.Sequence durationInFrames={OUTRO}>
        <Outro />
      </TransitionSeries.Sequence>
    </TransitionSeries>
    </AbsoluteFill>
  );
}
