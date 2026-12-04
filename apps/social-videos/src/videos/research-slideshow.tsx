import { AbsoluteFill } from "remotion";
import { fade } from "@remotion/transitions/fade";
import { slide } from "@remotion/transitions/slide";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { MUSIC_FOR_LAYOUT } from "../theme";
import {
  RESEARCH_SLIDE_FRAMES,
  RESEARCH_SLIDE_ORDER,
  RESEARCH_TRANSITION_FRAMES,
  type ResearchSpot,
} from "../kit/research-catalog";
import { MusicBed } from "../kit/shell";
import { ResearchPromo } from "./research-promo";

export function ResearchSlideshow({ spot }: { spot: ResearchSpot }) {
  const total = RESEARCH_SLIDE_ORDER.length;

  return (
    <AbsoluteFill>
      <MusicBed bed={MUSIC_FOR_LAYOUT.split} />
      <TransitionSeries>
        {RESEARCH_SLIDE_ORDER.flatMap((layout, index) => {
          const sequence = (
            <TransitionSeries.Sequence key={layout} durationInFrames={RESEARCH_SLIDE_FRAMES[layout]}>
              <ResearchPromo
                spot={spot}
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
              timing={linearTiming({ durationInFrames: RESEARCH_TRANSITION_FRAMES })}
            />,
            sequence,
          ];
        })}
      </TransitionSeries>
    </AbsoluteFill>
  );
}
