import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Archer Agent",
    short_name: "Archer",
    description: "Agentic execution on Robinhood Chain. No wallet needed.",
    start_url: "/",
    display: "standalone",
    background_color: "#09100d",
    theme_color: "#09100d",
    icons: [
      {
        src: "/icon.png",
        sizes: "1024x1024",
        type: "image/png",
      },
    ],
  };
}
