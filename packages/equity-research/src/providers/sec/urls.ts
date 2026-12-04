import { displayAccession, normalizeAccession, normalizeCik } from "../../identity/normalizers.js";
import { EquityResearchError } from "../../domain/errors.js";

const SEC_DATA_ORIGIN = "https://data.sec.gov";
const SEC_WWW_ORIGIN = "https://www.sec.gov";

export function secTickerExchangeUrl(): URL {
  return new URL("/files/company_tickers_exchange.json", SEC_WWW_ORIGIN);
}

export function secSubmissionsUrl(cik: string): URL {
  return new URL(`/submissions/CIK${normalizeCik(cik)}.json`, SEC_DATA_ORIGIN);
}

export function secSubmissionsHistoryUrl(filename: string): URL {
  if (!/^CIK\d{10}-submissions-\d{3}\.json$/.test(filename)) {
    throw new EquityResearchError("provider_policy_blocked", "Unsafe SEC submissions history filename");
  }
  return new URL(`/submissions/${filename}`, SEC_DATA_ORIGIN);
}

export function secCompanyFactsUrl(cik: string): URL {
  return new URL(`/api/xbrl/companyfacts/CIK${normalizeCik(cik)}.json`, SEC_DATA_ORIGIN);
}

export function secArchiveDirectory(cik: string, accession: string): URL {
  const cikNumber = String(Number.parseInt(normalizeCik(cik), 10));
  return new URL(`/Archives/edgar/data/${cikNumber}/${normalizeAccession(accession)}/`, SEC_WWW_ORIGIN);
}

export function secFilingIndexUrl(cik: string, accession: string): URL {
  return new URL("index.json", secArchiveDirectory(cik, accession));
}

export function secFilingIndexPageUrl(cik: string, accession: string): URL {
  return new URL(`${displayAccession(accession)}-index.html`, secArchiveDirectory(cik, accession));
}

export function secFilingDocumentUrl(cik: string, accession: string, filename: string): URL {
  if (!/^[A-Za-z0-9_.-]+$/.test(filename) || filename === "." || filename === "..") {
    throw new EquityResearchError("provider_policy_blocked", "Unsafe SEC filename");
  }
  return new URL(filename, secArchiveDirectory(cik, accession));
}

export function assertAllowedSecUrl(url: URL): void {
  if (url.protocol !== "https:") throw new EquityResearchError("provider_policy_blocked", "SEC requests require HTTPS");
  if (url.hostname === "data.sec.gov") {
    if (!url.pathname.startsWith("/submissions/") && !url.pathname.startsWith("/api/xbrl/")) {
      throw new EquityResearchError("provider_policy_blocked", "SEC data path is not allowlisted");
    }
    return;
  }
  if (url.hostname === "www.sec.gov") {
    if (!url.pathname.startsWith("/Archives/") && url.pathname !== "/files/company_tickers_exchange.json") {
      throw new EquityResearchError("provider_policy_blocked", "SEC web path is not allowlisted");
    }
    return;
  }
  throw new EquityResearchError("provider_policy_blocked", "SEC host is not allowlisted");
}
