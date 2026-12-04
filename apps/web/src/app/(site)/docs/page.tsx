import type { Metadata } from "next";
import { getEnv } from "@robinhood-agent/config";
import { DocsPage } from "@/components/site/docs-page";

const title = "Documentation: Archer Agent";
const description =
  "Learn how to use Archer Agent for guest research, Robinhood account context, controlled trade preparation, approvals, automations, and execution follow-through.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: "/docs" },
  openGraph: {
    type: "website",
    url: "/docs",
    siteName: "Archer Agent",
    title,
    description,
  },
  twitter: {
    card: "summary_large_image",
    site: "@archeragentAI",
    title,
    description,
  },
};

export default function DocumentationPage() {
  return <DocsPage appOrigin={getEnv().APP_ORIGIN} />;
}
