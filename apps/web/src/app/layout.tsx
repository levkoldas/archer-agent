import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { connection } from "next/server";
import { getEnv } from "@robinhood-agent/config";
import { Providers } from "@/components/providers";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(getEnv().SITE_ORIGIN),
  applicationName: "Archer Agent",
  title: { default: "Archer Agent", template: "%s · Archer Agent" },
  description:
    "Portfolio tracking, market research, trading, watchlists, scans and automations with Archer Agent.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [{ url: "/icon.png", type: "image/png", sizes: "1024x1024" }],
    shortcut: "/icon.png",
    apple: "/icon.png",
  },
  category: "finance",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "dark",
  themeColor: "#000000",
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // Framework scripts must render with the request's CSP nonce, not at build time.
  await connection();
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
