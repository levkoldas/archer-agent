import type { BackgroundKind } from "../theme";
import { FPS } from "../theme";

export type ResearchSpot = "overview" | "financials" | "filings";

type ResearchCopy = {
  key: ResearchSpot;
  eyebrow: string;
  title: string;
  subtitle: string;
  caption: string;
  stats: Array<{ value: string; label: string }>;
  url: string;
  closeupBg: BackgroundKind;
  splitBg: BackgroundKind;
  billboardBg: BackgroundKind;
};

export const RESEARCH_SPOTS: Record<ResearchSpot, ResearchCopy> = {
  overview: {
    key: "overview",
    eyebrow: "Shipped · Research",
    title: "The issuer page is live",
    subtitle: "Open a Stock Token name and read the company — metrics, statements, filings — without leaving Archer.",
    caption: "Signed in → Research. Pick a name.",
    stats: [
      { value: "Overview", label: "issuer snapshot" },
      { value: "Financials", label: "comparable XBRL" },
      { value: "Filings", label: "the source docs" },
    ],
    url: "/research",
    closeupBg: "spotlight",
    splitBg: "mesh",
    billboardBg: "void",
  },
  financials: {
    key: "financials",
    eyebrow: "Research · Statements",
    title: "Numbers with a paper trail",
    subtitle: "Quarterly observations from SEC XBRL. Click a cell for period, accession, and how it was derived.",
    caption: "Income, balance, cash flow. The filing stays the source.",
    stats: [
      { value: "Income", label: "statement" },
      { value: "Cash flow", label: "statement" },
      { value: "Provenance", label: "on every cell" },
    ],
    url: "/research/AAPL/financials",
    closeupBg: "grid",
    splitBg: "bands",
    billboardBg: "void",
  },
  filings: {
    key: "filings",
    eyebrow: "Research · Filings",
    title: "The 10-Q sits next to the number",
    subtitle: "Events, exhibits, sanitized full text. The document that produced the metric is one tab over.",
    caption: "SEC filings, indexed locally. Open the accession.",
    stats: [
      { value: "10-Q", label: "quarterly" },
      { value: "10-K", label: "annual" },
      { value: "8-K", label: "events" },
    ],
    url: "/research/AAPL/filings",
    closeupBg: "spotlight",
    splitBg: "mesh",
    billboardBg: "void",
  },
};

export const RESEARCH_SLIDE_ORDER = ["billboard", "split", "closeup"] as const;
type ResearchSlideLayout = (typeof RESEARCH_SLIDE_ORDER)[number];
export const RESEARCH_TRANSITION_FRAMES = 18;

export const RESEARCH_SLIDE_FRAMES: Record<ResearchSlideLayout, number> = {
  billboard: 8 * FPS,
  split: 11 * FPS,
  closeup: 11 * FPS,
};

export const RESEARCH_SLIDESHOW_FRAMES =
  RESEARCH_SLIDE_FRAMES.billboard +
  RESEARCH_SLIDE_FRAMES.split +
  RESEARCH_SLIDE_FRAMES.closeup -
  RESEARCH_TRANSITION_FRAMES * 2;

export const RESEARCH_COMPOSITION_ID: Record<ResearchSpot, string> = {
  overview: "ResearchOverview",
  financials: "ResearchFinancials",
  filings: "ResearchFilings",
};
