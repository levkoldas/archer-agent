import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  poweredByHeader: false,
  reactStrictMode: true,
  allowedDevOrigins: ["app.localhost", "localhost"],
  agentRules: false,
  // Keep the stable Babel-backed React Compiler; the Rust port is experimental.
  reactCompiler: true,
  // Workspace packages already ship compiled outputs. Optimize additional
  // third-party barrels without transpiling the workspace again.
  experimental: {
    agentUpgrade: false,
    optimizePackageImports: [
      "viem",
      "wagmi",
      "@tanstack/react-query",
      "@tanstack/react-table",
      "@reown/appkit",
    ],
  },
  // Next serves build-hashed images and chunks as immutable. Stable metadata
  // URLs must be able to observe changes between releases.
  headers() {
    return [
      {
        source: "/manifest.webmanifest",
        headers: [{ key: "cache-control", value: "public, max-age=3600" }],
      },
    ];
  },
  serverExternalPackages: [
    "ioredis",
    "bullmq",
    "@ethersproject/providers",
    "jsbi",
    "@arbitrum/sdk",
    "@morpho-org/morpho-sdk",
    "@morpho-org/blue-sdk",
    "@chainlink/ccip-sdk",
    "@alchemy/wallet-apis",
    "@alchemy/common",
  ],
};

export default nextConfig;
