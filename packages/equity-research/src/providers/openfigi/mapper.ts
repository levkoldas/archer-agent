import type { EquitySecurityType } from "@robinhood-agent/shared";
import type { IdentityCandidate } from "../../identity/resolver.js";
import type { OpenFigiMappingJob, OpenFigiMappingResponse, OpenFigiResultItem } from "./types.js";

function securityType(item: OpenFigiResultItem): EquitySecurityType {
  const value = `${item.securityType ?? ""} ${item.securityType2 ?? ""}`.toLowerCase();
  if (value.includes("depositary") || value.includes("adr")) return "adr";
  if (value.includes("etf")) return "etf";
  if (value.includes("fund")) return "fund";
  if (value.includes("preferred")) return "preferred_stock";
  if (value.includes("common stock") || value.includes("ordinary")) return "common_stock";
  return "other";
}

export function mapOpenFigiCandidates(
  jobs: readonly OpenFigiMappingJob[],
  response: OpenFigiMappingResponse,
  preferredTickers: readonly (string | null | undefined)[] = [],
): IdentityCandidate[] {
  const candidates: IdentityCandidate[] = [];
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    const result = response[index];
    if (!job || !result?.data) continue;
    const preferredTicker = preferredTickers[index]?.toUpperCase() ?? null;
    const representatives = new Map<string, IdentityCandidate>();
    for (const item of result.data) {
      const candidate: IdentityCandidate = {
        provider: "openfigi",
        providerId: item.figi,
        cik: null,
        isin: job.idValue,
        ticker: item.ticker ?? null,
        exchange: item.exchCode ?? null,
        exchangeMic: job.micCode ?? null,
        name: item.name ?? item.securityDescription ?? item.ticker ?? item.figi,
        securityType: securityType(item),
        countryCode: null,
        currency: job.currency ?? null,
        figi: item.figi,
        compositeFigi: item.compositeFIGI ?? null,
        shareClassFigi: item.shareClassFIGI ?? null,
      };
      // An exact ISIN can return hundreds of exchange-level FIGIs for one
      // share class. Preserve distinct share classes, but retain only the best
      // representative of each explicit class before persistence/scoring.
      const identityKey = candidate.shareClassFigi
        ? `share-class:${candidate.shareClassFigi}`
        : `listing:${candidate.providerId}`;
      const current = representatives.get(identityKey);
      if (!current) {
        representatives.set(identityKey, candidate);
        continue;
      }
      const candidateRank =
        Number(Boolean(preferredTicker) && candidate.ticker?.toUpperCase() === preferredTicker) * 2 +
        Number(candidate.figi === candidate.compositeFigi);
      const currentRank =
        Number(Boolean(preferredTicker) && current.ticker?.toUpperCase() === preferredTicker) * 2 +
        Number(current.figi === current.compositeFigi);
      if (candidateRank > currentRank || (candidateRank === currentRank && candidate.providerId < current.providerId)) {
        representatives.set(identityKey, candidate);
      }
    }
    candidates.push(...representatives.values());
  }
  return candidates;
}
