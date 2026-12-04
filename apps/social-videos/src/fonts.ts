import { loadFont } from "@remotion/google-fonts/SpaceGrotesk";

export const { fontFamily: spaceGrotesk, waitUntilDone: waitUntilSpaceGrotesk } = loadFont("normal", {
  weights: ["400", "500", "600", "700"],
  subsets: ["latin"],
});

void waitUntilSpaceGrotesk();
