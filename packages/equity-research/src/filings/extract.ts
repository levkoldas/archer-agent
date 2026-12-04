import { sanitizeFilingMarkup } from "./sanitize.js";

export type FilingSection = { heading: string; item: string | null; start: number; end: number; text: string };

export const FILING_EXTRACTOR_VERSION = "sec-item-headings-v1";

const ITEM_HEADING = /^\s*(?:item\s+)?(1a|1b|1c|2|3|4|5|6|7a?|8|9a?|9b|9c|10|11|12|13|14|15|16)\.?\s+(.{2,160})$/i;

export function sectionSanitizedFilingText(text: string): FilingSection[] {
  const headings: Array<{ heading: string; item: string | null; start: number }> = [];
  let offset = 0;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newlineIndex = text.indexOf("\n", lineStart);
    const lineEnd = newlineIndex === -1 ? text.length : newlineIndex;
    const line = text.slice(lineStart, lineEnd);
    const trimmed = line.trim();
    const match = ITEM_HEADING.exec(trimmed);
    const looksLikeHeading =
      match ||
      (/^[A-Z][A-Z\d &,'’()/.:-]{4,120}$/.test(trimmed) && /^(?:[^\s]+\s+){0,15}[^\s]+$/.test(trimmed));
    if (looksLikeHeading) headings.push({ heading: trimmed, item: match?.[1]?.toUpperCase() ?? null, start: offset });
    offset += line.length + 1;
    if (newlineIndex === -1) break;
    lineStart = newlineIndex + 1;
  }
  if (headings.length === 0) return [{ heading: "Document", item: null, start: 0, end: text.length, text }];
  return headings.map((heading, index) => {
    const end = headings[index + 1]?.start ?? text.length;
    return { ...heading, end, text: text.slice(heading.start, end).trim() };
  });
}

export function extractFilingSections(markup: string): { text: string; sections: FilingSection[] } {
  const text = sanitizeFilingMarkup(markup);
  return { text, sections: sectionSanitizedFilingText(text) };
}
