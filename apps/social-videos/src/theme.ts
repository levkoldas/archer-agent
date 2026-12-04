export const FPS = 30;
export const WIDTH = 1920;
export const HEIGHT = 1080;

/** Visual tokens aligned to apps/web globals (oklch primaries mapped to hex). */
export const archerTheme = {
  bg: "#101714",
  bgDeep: "#0a0f0d",
  bgElevated: "#141c18",
  card: "#1a2420",
  cardHover: "#1f2b26",
  surface2: "#18211d",
  primary: "#5ee4a0",
  primarySoft: "rgba(94, 228, 160, 0.14)",
  primaryGlow: "rgba(94, 228, 160, 0.32)",
  accent: "#e4c15e",
  border: "rgba(255, 255, 255, 0.08)",
  borderStrong: "rgba(94, 228, 160, 0.28)",
  foreground: "#f0f5f2",
  muted: "#8fa396",
  destructive: "#f87171",
} as const;

export type BackgroundKind = "mesh" | "grid" | "spotlight" | "void" | "bands";
export type LayoutKind = "closeup" | "split" | "billboard" | "kinetic";
export type MusicBedId = "pulse" | "drive" | "glow" | "swell";

export const MUSIC_BEDS: Record<MusicBedId, { file: string; volume: number }> = {
  pulse: { file: "audio/archer-pulse.wav", volume: 0.16 },
  drive: { file: "audio/archer-drive.wav", volume: 0.16 },
  glow: { file: "audio/archer-glow.wav", volume: 0.16 },
  swell: { file: "audio/archer-swell.wav", volume: 0.16 },
};

export const MUSIC_FOR_LAYOUT: Record<LayoutKind, MusicBedId> = {
  closeup: "pulse",
  split: "drive",
  billboard: "glow",
  kinetic: "glow",
};

export const MUSIC_FOR_FEATURE: Record<"receipt" | "connections" | "todos" | "chat", MusicBedId> = {
  receipt: "pulse",
  connections: "drive",
  todos: "glow",
  chat: "pulse",
};

export const SAFE = {
  top: 48,
  right: 56,
  bottom: 48,
  left: 56,
} as const;
