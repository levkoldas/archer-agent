import type { ReactNode } from "react";
import { useCurrentFrame } from "remotion";
import { MUSIC_FOR_LAYOUT, type LayoutKind } from "../theme";
import { FEATURES, type FeatureKey } from "../kit/catalog";
import { VideoShell } from "../kit/shell";
import { BillboardLayout, CloseupLayout, KineticLayout, SplitLayout, SlideDots } from "../kit/layouts";
import { ChatControlsMock, ConnectionUsageMock, RunReceiptMock, TodoPageMock } from "../kit/product";

function FeatureMock({ feature }: { feature: FeatureKey }) {
  const frame = useCurrentFrame();
  switch (feature) {
    case "receipt":
      return <RunReceiptMock expanded={frame > 72} highlight={frame > 48} />;
    case "connections":
      return <ConnectionUsageMock highlightKey={frame > 60 && frame < 280 ? "coingecko" : null} />;
    case "todos":
      return <TodoPageMock highlight={frame > 50} checkedCount={frame > 100 ? 2 : 1} />;
    case "chat":
      return <ChatControlsMock showActions={frame > 55 && frame < 320} />;
    default: {
      const exhaustive: never = feature;
      return exhaustive;
    }
  }
}

export function FeaturePromo({
  feature,
  layout,
  music = true,
  slideIndex,
  slideCount,
}: {
  feature: FeatureKey;
  layout: LayoutKind;
  music?: boolean;
  slideIndex?: number;
  slideCount?: number;
}) {
  const copy = FEATURES[feature];
  const mock = <FeatureMock feature={feature} />;
  const background =
    layout === "closeup"
      ? copy.closeupBg
      : layout === "split"
        ? copy.splitBg
        : layout === "billboard"
          ? copy.billboardBg
          : copy.kineticBg;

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
        <KineticLayout lines={copy.kinetic} url={copy.url}>
          {mock}
        </KineticLayout>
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
