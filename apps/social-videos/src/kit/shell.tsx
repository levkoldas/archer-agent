import type { ReactNode } from "react";
import { AbsoluteFill, Audio, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { archerTheme, MUSIC_BEDS, SAFE, type BackgroundKind, type MusicBedId } from "../theme";
import { spaceGrotesk } from "../fonts";
import { SceneBackground } from "./backgrounds";

export function CornerLogo({ delay = 0 }: { delay?: number }) {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame - delay, [0, 16], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <div
      style={{
        position: "absolute",
        top: SAFE.top,
        right: SAFE.right,
        zIndex: 40,
        display: "flex",
        alignItems: "center",
        gap: 14,
        opacity,
        pointerEvents: "none",
      }}
    >
      <Img src={staticFile("archer-mark.png")} style={{ width: 72, height: 72, borderRadius: 16 }} />
      <span
        style={{
          fontFamily: spaceGrotesk,
          fontSize: 22,
          fontWeight: 700,
          letterSpacing: "0.14em",
          color: archerTheme.foreground,
        }}
      >
        ARCHER
      </span>
    </div>
  );
}

export function MusicBed({ bed = "pulse", volume }: { bed?: MusicBedId; volume?: number }) {
  const frame = useCurrentFrame();
  const { durationInFrames, fps } = useVideoConfig();
  const preset = MUSIC_BEDS[bed];
  const level = volume ?? preset.volume;
  const fadeIn = interpolate(frame, [0, Math.round(fps * 0.7)], [0, 1], { extrapolateRight: "clamp" });
  const fadeOut = interpolate(
    frame,
    [Math.max(0, durationInFrames - Math.round(fps * 1.3)), durationInFrames],
    [1, 0],
    { extrapolateLeft: "clamp" },
  );

  return <Audio src={staticFile(preset.file)} volume={level * fadeIn * fadeOut} loop />;
}

export function VideoShell({
  children,
  background = "mesh",
  music = true,
  bed = "pulse",
  hideCornerLogo = false,
}: {
  children: ReactNode;
  background?: BackgroundKind;
  music?: boolean;
  bed?: MusicBedId;
  hideCornerLogo?: boolean;
}) {
  return (
    <AbsoluteFill>
      <SceneBackground kind={background} />
      {children}
      {hideCornerLogo ? null : <CornerLogo />}
      {music ? <MusicBed bed={bed} /> : null}
    </AbsoluteFill>
  );
}
