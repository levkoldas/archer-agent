import { Composition } from "remotion";
import { FPS, HEIGHT, WIDTH } from "./theme";
import {
  FEATURES,
  FEATURE_COMPOSITION_ID,
  FEATURE_SLIDESHOW_FRAMES,
  type FeatureKey,
} from "./kit/catalog";
import { FeatureSlideshow } from "./videos/feature-slideshow";
import { ArcherFeatureReel, featureReelDuration } from "./videos/archer-feature-reel";
import { OddyseyPartnership, oddyseyPartnershipDuration } from "./videos/oddysey-partnership";
import { ConnectionHealthStill, ConnectionUsageGraph, ChartsInChatStill, RunReceiptGraph } from "./videos/stat-stills";
import {
  RESEARCH_COMPOSITION_ID,
  RESEARCH_SLIDESHOW_FRAMES,
  RESEARCH_SPOTS,
  type ResearchSpot,
} from "./kit/research-catalog";
import { ResearchSlideshow } from "./videos/research-slideshow";
import {
  ResearchArticleBanner,
  ResearchMetricsStill,
  ResearchScreenerStill,
  ResearchValuationStill,
} from "./videos/research-stills";

const RESEARCH_KEYS = Object.keys(RESEARCH_SPOTS) as ResearchSpot[];

function ResearchSpotSlideshow({ spot }: { spot: ResearchSpot }) {
  return <ResearchSlideshow spot={spot} />;
}

const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

function Slideshow({ feature }: { feature: FeatureKey }) {
  return <FeatureSlideshow feature={feature} />;
}

export function RemotionRoot() {
  return (
    <>
      <Composition
        id="ArcherFeatureReel"
        component={ArcherFeatureReel}
        durationInFrames={featureReelDuration}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="OddyseyPartnership"
        component={OddyseyPartnership}
        durationInFrames={oddyseyPartnershipDuration}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="ConnectionUsageGraph"
        component={ConnectionUsageGraph}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="RunReceiptGraph"
        component={RunReceiptGraph}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="ConnectionHealthStill"
        component={ConnectionHealthStill}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="ChartsInChatStill"
        component={ChartsInChatStill}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      {FEATURE_KEYS.map((feature) => (
        <Composition
          key={FEATURE_COMPOSITION_ID[feature]}
          id={FEATURE_COMPOSITION_ID[feature]}
          component={Slideshow}
          durationInFrames={FEATURE_SLIDESHOW_FRAMES}
          fps={FPS}
          width={WIDTH}
          height={HEIGHT}
          defaultProps={{ feature }}
        />
      ))}
      {RESEARCH_KEYS.map((spot) => (
        <Composition
          key={RESEARCH_COMPOSITION_ID[spot]}
          id={RESEARCH_COMPOSITION_ID[spot]}
          component={ResearchSpotSlideshow}
          durationInFrames={RESEARCH_SLIDESHOW_FRAMES}
          fps={FPS}
          width={WIDTH}
          height={HEIGHT}
          defaultProps={{ spot }}
        />
      ))}
      <Composition
        id="ResearchMetricsStill"
        component={ResearchMetricsStill}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="ResearchScreenerStill"
        component={ResearchScreenerStill}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="ResearchValuationStill"
        component={ResearchValuationStill}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="ResearchArticleBanner"
        component={ResearchArticleBanner}
        durationInFrames={30}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
    </>
  );
}
