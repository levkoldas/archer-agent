import { createHash } from "node:crypto";
import type { FilingUpsert } from "../../ports/repositories.js";
import { displayAccession, normalizeAccession, normalizeCik } from "../../identity/normalizers.js";
import { classifyFiling } from "../../filings/classify.js";
import type { SecFilingColumns, SecSubmissions } from "./types.js";
import { secArchiveDirectory, secFilingDocumentUrl } from "./urls.js";

function at<T>(values: T[] | undefined, index: number): T | undefined {
  return values?.[index];
}

function validDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validTimestamp(value: string | undefined): string | null {
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

export function filingRegimeFromSubmissions(
  input: SecSubmissions,
): "domestic" | "foreign_private" | "fund" | "private" | "unknown" {
  const forms = new Set(input.filings.recent.form);
  if ([...forms].some((form) => form.startsWith("N-"))) return "fund";
  if ([...forms].some((form) => ["20-F", "40-F", "6-K"].includes(form.replace(/\/A$/, "")))) return "foreign_private";
  if ([...forms].some((form) => ["10-K", "10-Q", "8-K"].includes(form.replace(/\/A$/, "")))) return "domestic";
  return "unknown";
}

export function normalizeRecentFilings(issuerId: string, input: SecSubmissions): FilingUpsert[] {
  const cik = normalizeCik(input.cik);
  return normalizeFilingColumns(issuerId, cik, input.filings.recent);
}

export function normalizeFilingColumns(issuerId: string, cikInput: string, recent: SecFilingColumns): FilingUpsert[] {
  const cik = normalizeCik(cikInput);
  const rows: FilingUpsert[] = [];
  for (let index = 0; index < recent.accessionNumber.length; index += 1) {
    const rawAccession = recent.accessionNumber[index];
    const form = recent.form[index];
    const filedDate = recent.filingDate[index];
    const primaryDocument = recent.primaryDocument[index];
    if (!rawAccession || !form || !validDate(filedDate) || !primaryDocument) continue;
    let accessionNumber: string;
    let sourceUrl: string;
    try {
      accessionNumber = normalizeAccession(rawAccession);
      sourceUrl = secFilingDocumentUrl(cik, accessionNumber, primaryDocument).toString();
    } catch {
      continue;
    }
    const baseForm = form.replace(/\/A$/, "");
    const archivePath = secArchiveDirectory(cik, accessionNumber).pathname;
    const reportDate = at(recent.reportDate, index);
    const normalizedReportDate = validDate(reportDate) ? reportDate : null;
    const acceptedAt = validTimestamp(at(recent.acceptanceDateTime, index));
    const fileNumber = at(recent.fileNumber, index) || null;
    const filmNumber = at(recent.filmNumber, index) || null;
    const items = (at(recent.items, index) ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const inlineXbrl = at(recent.isInlineXBRL, index) === 1;
    const metadata = {
      accessionNumber,
      form,
      filedDate,
      reportDate: normalizedReportDate,
      acceptedAt,
      primaryDocument,
      fileNumber,
      filmNumber,
      items,
      inlineXbrl,
    };
    rows.push({
      issuerId,
      accessionNumber,
      displayAccession: displayAccession(accessionNumber),
      form,
      baseForm,
      amendment: form.endsWith("/A"),
      filedDate,
      reportDate: normalizedReportDate,
      acceptedAt,
      primaryDocument,
      fileNumber,
      filmNumber,
      items,
      inlineXbrl,
      sourceUrl,
      archivePath,
      metadataHash: createHash("sha256").update(JSON.stringify(metadata)).digest("hex"),
      category: classifyFiling(form).category,
    });
  }
  return rows;
}
