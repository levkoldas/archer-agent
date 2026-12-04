import type { Metadata } from "next";
import { getEnv } from "@robinhood-agent/config";
import { LandingPage } from "@/components/site/landing-page";

const env = getEnv();
const title = "Archer Agent: Agentic Execution on Robinhood Chain";
const description = "No wallet needed. Seamless in-app AI trading tools built for agentic execution on Robinhood Chain.";

export const metadata: Metadata = {
  metadataBase: new URL(env.SITE_ORIGIN),
  title: { absolute: title },
  description,
  keywords: [
    "Archer Agent",
    "Robinhood Chain",
    "AI trading agent",
    "agentic execution",
    "AI trading tools",
    "Robinhood AI",
  ],
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "Archer Agent",
    title,
    description,
    images: [{ url: "/social-card", width: 1200, height: 630, alt: "Archer Agent" }],
  },
  twitter: {
    card: "summary_large_image",
    site: "@archeragentAI",
    creator: "@archeragentAI",
    title,
    description,
    images: ["/social-card"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1 },
  },
};

export default function HomePage() {
  return <LandingPage appOrigin={getEnv().APP_ORIGIN} />;
}
