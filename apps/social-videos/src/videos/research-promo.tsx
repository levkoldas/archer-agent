import type { ReactNode } from "react";
import { useCurrentFrame } from "remotion";
import { MUSIC_FOR_LAYOUT, type LayoutKind } from "../theme";
import { RESEARCH_SPOTS, type ResearchSpot } from "../kit/research-catalog";
import { VideoShell } from "../kit/shell";
import { BillboardLayout, CloseupLayout, SplitLayout, SlideDots } from "../kit/layouts";
import { ResearchFilingsMock, ResearchFinancialsMock, ResearchOverviewMock } from "../kit/research-mocks";

function ResearchMock({ spot }: { spot: ResearchSpot }) {
  const frame = useCurrentFrame();
  switch (spot) {
    case "overview":
      return <ResearchOverviewMock highlight={frame > 48} />;
    case "financials":
      return <ResearchFinancialsMock showProvenance={frame > 70} />;
    case "filings":
      return <ResearchFilingsMock highlight={frame > 48} />;
    default: {
      const exhaustive: never = spot;
      return exhaustive;
    }
  }
}

export function ResearchPromo({
  spot,
  layout,
  music = true,
  slideIndex,
  slideCount,
}: {
  spot: ResearchSpot;
  layout: LayoutKind;
  music?: boolean;
  slideIndex?: number;
  slideCount?: number;
}) {
  const copy = RESEARCH_SPOTS[spot];
  const mock = <ResearchMock spot={spot} />;
  const background =
    layout === "closeup" ? copy.closeupBg : layout === "split" ? copy.splitBg : copy.billboardBg;

  let body: ReactNode;
  switch (layout) {
    case "closeup":
      body = (
        <CloseupLayout caption={copy.caption} url={copy.url}>
          {mock}
        </CloseupLayout>
      );
      break;
    case "split":
      body = (
        <SplitLayout eyebrow={copy.eyebrow} title={copy.title} subtitle={copy.subtitle} url={copy.url}>
          {mock}
        </SplitLayout>
      );
      break;
    case "billboard":
      body = <BillboardLayout eyebrow={copy.eyebrow} title={copy.title} stats={copy.stats} />;
      break;
    case "kinetic":
      body = (
        <SplitLayout eyebrow={copy.eyebrow} title={copy.title} subtitle={copy.subtitle} url={copy.url}>
          {mock}
        </SplitLayout>
      );
      break;
    default: {
      const exhaustive: never = layout;
      return exhaustive;
    }
  }

  return (
    <VideoShell background={background} music={music} bed={MUSIC_FOR_LAYOUT[layout]}>
      {body}
      {slideIndex != null && slideCount != null ? <SlideDots index={slideIndex} total={slideCount} /> : null}
    </VideoShell>
  );
}
