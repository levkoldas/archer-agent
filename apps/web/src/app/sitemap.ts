import type { MetadataRoute } from "next";
import { getEnv } from "@robinhood-agent/config";

export default function sitemap(): MetadataRoute.Sitemap {
  const siteOrigin = getEnv().SITE_ORIGIN;
  return [
    {
      url: siteOrigin,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: new URL("/docs", siteOrigin).toString(),
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.8,
    },
  ];
}
