import type { BackgroundKind } from "../theme";
import { FPS } from "../theme";

export type FeatureKey = "receipt" | "connections" | "todos" | "chat";

type FeatureCopy = {
  key: FeatureKey;
  eyebrow: string;
  title: string;
  subtitle: string;
  caption: string;
  kinetic: string[];
  stats: Array<{ value: string; label: string }>;
  url: string;
  closeupBg: BackgroundKind;
  splitBg: BackgroundKind;
  billboardBg: BackgroundKind;
  kineticBg: BackgroundKind;
};

/** Reuse this catalog when adding future product videos. */
export const FEATURES: Record<FeatureKey, FeatureCopy> = {
  receipt: {
    key: "receipt",
    eyebrow: "New in Agent",
    title: "Run receipt",
    subtitle: "Every tool Archer called — source, latency, success — under the reply.",
    caption: "Sources & tools. Expand any reply.",
    kinetic: ["Agent", "See the work.", "Not just the answer."],
    stats: [
      { value: "3", label: "tools this run" },
      { value: "1.2s", label: "total latency" },
      { value: "100%", label: "succeeded" },
    ],
    url: "/agent",
    closeupBg: "spotlight",
    splitBg: "mesh",
    billboardBg: "void",
    kineticBg: "grid",
  },
  connections: {
    key: "connections",
    eyebrow: "Connections",
    title: "Usage you can see",
    subtitle: "Weekly runs, calls, success rate, top tool, and last used — per source.",
    caption: "Know what your connections actually do.",
    kinetic: ["Sources", "Runs. Calls.", "This week."],
    stats: [
      { value: "12", label: "runs this week" },
      { value: "96%", label: "success" },
      { value: "2h", label: "last used" },
    ],
    url: "/connections",
    closeupBg: "mesh",
    splitBg: "bands",
    billboardBg: "void",
    kineticBg: "grid",
  },
  todos: {
    key: "todos",
    eyebrow: "Workspace",
    title: "To-do, its own page",
    subtitle: "Drag, check off, add. Chat stays chat.",
    caption: "Tasks live at /todos — not in the sidebar.",
    kinetic: ["Workspace", "Out of the sidebar.", "Onto the page."],
    stats: [
      { value: "/todos", label: "dedicated route" },
      { value: "Drag", label: "to reorder" },
      { value: "Done", label: "when you check it" },
    ],
    url: "/todos",
    closeupBg: "spotlight",
    splitBg: "mesh",
    billboardBg: "bands",
    kineticBg: "grid",
  },
  chat: {
    key: "chat",
    eyebrow: "Agent chat",
    title: "Edit & resend",
    subtitle: "Fix a prompt. Rerun. Don’t start a new thread.",
    caption: "Hover your message. Edit or resend.",
    kinetic: ["Chat", "Fix the prompt.", "Keep the thread."],
    stats: [
      { value: "Edit", label: "in place" },
      { value: "Resend", label: "same thread" },
      { value: "0", label: "lost context" },
    ],
    url: "/agent",
    closeupBg: "spotlight",
    splitBg: "mesh",
    billboardBg: "void",
    kineticBg: "bands",
  },
};

export const FEATURE_SLIDE_ORDER = ["billboard", "split", "closeup"] as const;

type FeatureSlideLayout = (typeof FEATURE_SLIDE_ORDER)[number];

export const SLIDE_TRANSITION_FRAMES = 18;

export const FEATURE_SLIDE_FRAMES: Record<FeatureSlideLayout, number> = {
  billboard: 8 * FPS,
  split: 11 * FPS,
  closeup: 11 * FPS,
};

export const FEATURE_SLIDESHOW_FRAMES =
  FEATURE_SLIDE_FRAMES.billboard +
  FEATURE_SLIDE_FRAMES.split +
  FEATURE_SLIDE_FRAMES.closeup -
  SLIDE_TRANSITION_FRAMES * 2;

export const FEATURE_COMPOSITION_ID: Record<FeatureKey, string> = {
  receipt: "RunReceipt",
  connections: "ConnectionUsage",
  todos: "TodoPage",
  chat: "ChatEdit",
};
