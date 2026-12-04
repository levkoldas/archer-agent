import type { FilingSection } from "./extract.js";

export const FILING_CHUNKER_VERSION = "heading-chars-v1";

type FilingChunk = {
  ordinal: number;
  headingPath: string[];
  characterStart: number;
  characterEnd: number;
  normalizedText: string;
};

const TARGET_CHARS = 4_000;
const MAX_CHARS = 4_800;
const OVERLAP_CHARS = 400;

function breakAtBoundary(text: string, desired: number): number {
  const floor = Math.max(0, desired - 800);
  const paragraph = text.lastIndexOf("\n\n", desired);
  if (paragraph >= floor) return paragraph + 2;
  const sentence = Math.max(text.lastIndexOf(". ", desired), text.lastIndexOf("; ", desired));
  return sentence >= floor ? sentence + 2 : desired;
}

export function chunkFilingSections(sections: readonly FilingSection[]): FilingChunk[] {
  const chunks: FilingChunk[] = [];
  for (const section of sections) {
    let localStart = 0;
    while (localStart < section.text.length) {
      const remaining = section.text.length - localStart;
      const desired = localStart + Math.min(remaining, TARGET_CHARS);
      const localEnd = remaining <= MAX_CHARS ? section.text.length : breakAtBoundary(section.text, desired);
      const normalizedText = section.text.slice(localStart, localEnd).trim();
      if (normalizedText) {
        chunks.push({
          ordinal: chunks.length,
          headingPath: [section.heading],
          characterStart: section.start + localStart,
          characterEnd: section.start + localEnd,
          normalizedText,
        });
      }
      if (localEnd >= section.text.length) break;
      localStart = Math.max(localStart + 1, localEnd - OVERLAP_CHARS);
    }
  }
  return chunks;
}
