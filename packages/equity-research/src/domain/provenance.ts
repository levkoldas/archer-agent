import { createHash } from "node:crypto";
import type { ResearchProvider } from "@robinhood-agent/shared";

export function sourceId(provider: ResearchProvider, naturalKey: string): string {
  return `${provider}:${createHash("sha256").update(naturalKey).digest("hex").slice(0, 24)}`;
}

