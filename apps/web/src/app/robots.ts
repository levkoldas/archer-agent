import type { MetadataRoute } from "next";
import { getEnv } from "@robinhood-agent/config";

export default function robots(): MetadataRoute.Robots {
  const siteOrigin = getEnv().SITE_ORIGIN;
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/api/mesh", "/api/mesh/"],
      disallow: [
        "/api/",
        "/agent",
        "/connections",
        "/portfolio",
        "/orders",
        "/watchlists",
        "/scans",
        "/automations",
        "/settings",
      ],
    },
    sitemap: new URL("/sitemap.xml", siteOrigin).toString(),
    host: siteOrigin,
  };
}
