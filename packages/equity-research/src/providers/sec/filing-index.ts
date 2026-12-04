import type { SecFilingIndex } from "./types.js";

const stripTags = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();

type FilingIndexDocument = {
  sequence: number;
  filename: string;
  documentType: string | null;
  description: string | null;
  byteSize: number | null;
};

function parseFilingIndex(input: SecFilingIndex, primaryDocument: string | null): FilingIndexDocument[] {
  const allowed = new Set([".htm", ".html", ".txt", ".xml"]);
  const eligible = input.directory.item.filter((item) =>
    allowed.has(item.name.slice(item.name.lastIndexOf(".")).toLowerCase()),
  );
  const fallbackPrimary =
    primaryDocument && eligible.some((item) => item.name === primaryDocument)
      ? primaryDocument
      : (eligible.find((item) => /\.html?$/i.test(item.name))?.name ??
        eligible.find((item) => /\.txt$/i.test(item.name))?.name ??
        null);
  return eligible
    .map((item, index) => ({
      sequence: item.name === fallbackPrimary ? 0 : index + 1,
      filename: item.name,
      documentType: item.type ?? null,
      description: item.name === fallbackPrimary ? "Primary filing document" : null,
      byteSize: item.size === undefined ? null : Number(item.size),
    }))
    .sort((a, b) => a.sequence - b.sequence);
}

/** SEC's archive JSON has byte sizes but not filing document types. Merge it
 * with the fixed archive index page so EX-99 exhibits can be selected by
 * reported type instead of brittle filename guesses. No markup is rendered. */
export function parseFilingIndexPage(
  input: SecFilingIndex,
  html: string,
  primaryDocument: string | null,
): FilingIndexDocument[] {
  const byteSizeByFilename = new Map(
    input.directory.item.map((item) => [item.name, item.size === undefined ? null : Number(item.size)]),
  );
  const documents = new Map<string, FilingIndexDocument>();
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...(row[1] ?? "").matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1] ?? "");
    if (cells.length < 4) continue;
    const sequenceText = stripTags(cells[0] ?? "");
    const description = stripTags(cells[1] ?? "") || null;
    const filename = stripTags(cells[2] ?? "");
    const documentType = stripTags(cells[3] ?? "") || null;
    if (!/^\d+$/.test(sequenceText) || !/^[A-Za-z0-9_.-]+$/.test(filename) || !/\.(?:html?|txt|xml)$/i.test(filename))
      continue;
    const sizeText = stripTags(cells[4] ?? "").replace(/[^\d]/g, "");
    const parsedSize = sizeText ? Number(sizeText) : null;
    documents.set(filename, {
      sequence: Number(sequenceText),
      filename,
      documentType,
      description,
      byteSize: Number.isSafeInteger(parsedSize) ? parsedSize : (byteSizeByFilename.get(filename) ?? null),
    });
  }
  if (documents.size === 0) return parseFilingIndex(input, primaryDocument);
  const values = [...documents.values()];
  const primary =
    primaryDocument && documents.has(primaryDocument)
      ? primaryDocument
      : (values.find((document) => !/^EX-/i.test(document.documentType ?? ""))?.filename ??
        values[0]?.filename ??
        null);
  return values
    .map((document) =>
      document.filename === primary
        ? { ...document, sequence: 0, description: document.description ?? "Primary filing document" }
        : document,
    )
    .sort((left, right) => left.sequence - right.sequence || left.filename.localeCompare(right.filename));
}
