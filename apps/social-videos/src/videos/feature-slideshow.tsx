import { AbsoluteFill } from "remotion";
import { fade } from "@remotion/transitions/fade";
import { slide } from "@remotion/transitions/slide";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { MUSIC_FOR_FEATURE } from "../theme";
import {
  FEATURE_SLIDE_FRAMES,
  FEATURE_SLIDE_ORDER,
  SLIDE_TRANSITION_FRAMES,
  type FeatureKey,
} from "../kit/catalog";
import { MusicBed } from "../kit/shell";
import { FeaturePromo } from "./feature-promo";

export function FeatureSlideshow({ feature }: { feature: FeatureKey }) {
  const total = FEATURE_SLIDE_ORDER.length;

  return (
    <AbsoluteFill>
      <MusicBed bed={MUSIC_FOR_FEATURE[feature]} />
      <TransitionSeries>
        {FEATURE_SLIDE_ORDER.flatMap((layout, index) => {
          const sequence = (
            <TransitionSeries.Sequence key={layout} durationInFrames={FEATURE_SLIDE_FRAMES[layout]}>
              <FeaturePromo
                feature={feature}
                layout={layout}
                music={false}
                slideIndex={index}
                slideCount={total}
              />
            </TransitionSeries.Sequence>
          );

          if (index === 0) {
            return [sequence];
          }

          return [
            <TransitionSeries.Transition
              key={`${layout}-in`}
              presentation={index === 1 ? fade() : slide({ direction: "from-right" })}
              timing={linearTiming({ durationInFrames: SLIDE_TRANSITION_FRAMES })}
            />,
            sequence,
          ];
        })}
      </TransitionSeries>
    </AbsoluteFill>
  );
}
