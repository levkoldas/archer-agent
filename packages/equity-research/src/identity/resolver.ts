import { z } from "zod";
import {
  equitySecurityTypeSchema,
  type EquityAdrQuoteBasis,
  type EquityIdentityStatus,
  type EquitySecurityType,
  type EquitySharesBasis,
} from "@robinhood-agent/shared";
import { namesStronglyMatch, normalizeIsin } from "./normalizers.js";
import {
  identityEvidenceSchema,
  identityScoreSchema,
  scoreIdentityCandidate,
  type IdentityEvidence,
} from "./scoring.js";
import type { IdentityOverride, IdentityOverrideRegistry } from "./overrides.js";

export type IdentitySubject = {
  chainId: number;
  tokenAddress: string;
  rhjAssetId: string | null;
  tokenSymbol: string;
  tokenName: string;
  isin: string | null;
  countryCode: string | null;
  currency: string | null;
  expectedType: EquitySecurityType;
};

export const identityCandidateSchema = z.object({
  provider: z.enum(["persisted", "openfigi", "sec", "manual"]),
  providerId: z.string().min(1).max(300),
  cik: z
    .string()
    .regex(/^\d{10}$/)
    .nullable(),
  isin: z.string().min(1).max(32).nullable(),
  ticker: z.string().min(1).max(64).nullable(),
  exchange: z.string().min(1).max(120).nullable(),
  exchangeMic: z.string().min(1).max(16).nullable(),
  name: z.string().min(1).max(500),
  securityType: equitySecurityTypeSchema,
  countryCode: z.string().min(2).max(3).nullable(),
  currency: z.string().min(3).max(16).nullable(),
  figi: z.string().min(1).max(32).nullable(),
  compositeFigi: z.string().min(1).max(32).nullable(),
  shareClassFigi: z.string().min(1).max(32).nullable(),
  cikSourceProviderId: z.string().min(1).max(300).optional(),
});
export type IdentityCandidate = z.infer<typeof identityCandidateSchema>;

export const scoredIdentityCandidateSchema = identityCandidateSchema
  .merge(identityScoreSchema)
  .extend({ evidence: identityEvidenceSchema });
type ScoredIdentityCandidate = z.infer<typeof scoredIdentityCandidateSchema>;
export type IdentityResolution = {
  status: EquityIdentityStatus;
  accepted: ScoredIdentityCandidate | null;
  candidates: ScoredIdentityCandidate[];
  method: "curated_override" | "exact_isin" | "openfigi" | "sec_ticker" | "unresolved";
  locked: boolean;
  reason: string;
  adrRatio: string | null;
  adrQuoteBasis: EquityAdrQuoteBasis;
  sharesBasis: EquitySharesBasis;
};

export const IDENTITY_RESOLVER_VERSION = "identity-resolver:share-class-v3";

function evidenceFor(subject: IdentitySubject, candidate: IdentityCandidate): IdentityEvidence {
  const normalizedSubjectIsin = normalizeIsin(subject.isin);
  const normalizedCandidateIsin = normalizeIsin(candidate.isin);
  const exactIsin = Boolean(
    normalizedSubjectIsin && normalizedCandidateIsin && normalizedSubjectIsin === normalizedCandidateIsin,
  );
  const differentExactIsin = Boolean(
    normalizedSubjectIsin && normalizedCandidateIsin && normalizedSubjectIsin !== normalizedCandidateIsin,
  );
  const subjectFund = subject.expectedType === "fund" || subject.expectedType === "etf";
  const candidateFund = candidate.securityType === "fund" || candidate.securityType === "etf";
  const typeKnown = subject.expectedType !== "other";
  const compatibleSecurityType =
    !typeKnown || subject.expectedType === candidate.securityType || (subjectFund && candidateFund);
  return {
    subjectIsinAvailable: Boolean(normalizedSubjectIsin),
    exactIsin,
    exactPrimaryTicker: subject.tokenSymbol.toUpperCase() === candidate.ticker?.toUpperCase(),
    compatibleExchange: candidate.exchange !== null || candidate.exchangeMic !== null,
    strongNameMatch: namesStronglyMatch(subject.tokenName, candidate.name),
    compatibleSecurityType,
    compatibleCountryCurrency:
      (!subject.countryCode || !candidate.countryCode || subject.countryCode === candidate.countryCode) &&
      (!subject.currency || !candidate.currency || subject.currency === candidate.currency),
    securityTypeContradiction: typeKnown && !compatibleSecurityType,
    fundCompanyContradiction: typeKnown && subjectFund !== candidateFund,
    differentExactIsin,
  };
}

function overrideCandidate(override: IdentityOverride, candidates: readonly IdentityCandidate[]): IdentityCandidate | undefined {
  if (override.securityId) {
    return candidates.find((entry) => entry.provider === "persisted" && entry.providerId === override.securityId);
  }
  if (!override.isin && !override.ticker) return undefined;
  let match: IdentityCandidate | undefined;
  for (const candidate of candidates) {
    if (
      (override.isin && normalizeIsin(candidate.isin) !== override.isin) ||
      (override.ticker && candidate.ticker?.toUpperCase() !== override.ticker) ||
      (override.cik && candidate.cik !== override.cik) ||
      (override.exchangeMic && candidate.exchangeMic?.toUpperCase() !== override.exchangeMic) ||
      candidate.securityType !== override.securityType
    ) continue;
    if (match) return undefined;
    match = candidate;
  }
  return match;
}

const candidateProviderPrecedence: Record<IdentityCandidate["provider"], number> = {
  // A locally persisted exact security is the successful result of an earlier
  // resolution (or a locked operator decision) and therefore outranks remote
  // discovery. `manual` is retained for imported/operator-authored candidates.
  persisted: 0,
  manual: 0,
  openfigi: 1,
  sec: 2,
};

function dedupeIdentityCandidates(candidates: readonly IdentityCandidate[]): IdentityCandidate[] {
  return [
    ...new Map(candidates.map((candidate) => [`${candidate.provider}:${candidate.providerId}`, candidate])).values(),
  ];
}

function selectUnambiguousCandidate(candidates: readonly ScoredIdentityCandidate[]): {
  accepted: ScoredIdentityCandidate | null;
  ambiguous: boolean;
} {
  const resolved = candidates.filter((candidate) => candidate.status === "resolved");
  if (resolved.length === 0) return { accepted: null, ambiguous: false };

  const bestPrecedence = Math.min(...resolved.map((candidate) => candidateProviderPrecedence[candidate.provider]));
  const preferred = resolved.filter((candidate) => candidateProviderPrecedence[candidate.provider] === bestPrecedence);

  // An exact ISIN commonly maps to many venue-level FIGIs for one OpenFIGI
  // share class. Those are listing evidence for the same instrument, not
  // competing identities. Collapse only an explicit shared share-class FIGI;
  // distinct/missing share classes remain separate and therefore reviewable.
  const identities = new Map<string, ScoredIdentityCandidate[]>();
  for (const candidate of preferred) {
    const identityKey = candidate.shareClassFigi
      ? `${candidate.provider}:share-class:${candidate.shareClassFigi}`
      : `${candidate.provider}:candidate:${candidate.providerId}`;
    const identity = identities.get(identityKey) ?? [];
    identity.push(candidate);
    identities.set(identityKey, identity);
  }
  if (identities.size !== 1) return { accepted: null, ambiguous: true };
  const identity = identities.values().next().value ?? [];
  const accepted = [...identity].sort(
    (left, right) =>
      Number(right.figi !== null && right.figi === right.compositeFigi) -
        Number(left.figi !== null && left.figi === left.compositeFigi) ||
      left.providerId.localeCompare(right.providerId),
  )[0];
  return { accepted: accepted ?? null, ambiguous: false };
}

export class EquityIdentityResolver {
  constructor(private readonly overrides: IdentityOverrideRegistry) {}

  resolve(subject: IdentitySubject, candidates: readonly IdentityCandidate[]): IdentityResolution {
    const override = this.overrides.resolve(subject);
    if (override) {
      if (override.decision === "rejected") {
        return {
          status: "rejected",
          accepted: null,
          candidates: [],
          method: "curated_override",
          locked: true,
          reason: override.reason,
          adrRatio: null,
          adrQuoteBasis: "unknown",
          sharesBasis: "unknown",
        };
      }
      const candidate = overrideCandidate(override, candidates) ??
        identityCandidateSchema.parse({
          provider: override.securityId ? "persisted" : "manual",
          providerId:
            override.securityId ?? `override:${subject.rhjAssetId ?? `${subject.chainId}:${subject.tokenAddress}`}`,
          cik: override.cik ?? null,
          isin: override.isin ?? null,
          ticker: override.ticker ?? null,
          exchange: null,
          exchangeMic: override.exchangeMic ?? null,
          name: subject.tokenName,
          securityType: override.securityType,
          countryCode: subject.countryCode,
          currency: subject.currency,
          figi: null,
          compositeFigi: null,
          shareClassFigi: null,
        });
      const evidence = evidenceFor(subject, candidate);
      const scored = scoreIdentityCandidate(evidence);
      const accepted = {
        ...candidate,
        ...scored,
        score: 1,
        status: "resolved" as const,
        components: { ...scored.components, curated_override: 1 },
        evidence,
      };
      return {
        status: "resolved",
        accepted,
        candidates: [accepted],
        method: "curated_override",
        locked: true,
        reason: override.reason,
        adrRatio: override.adrRatio ?? null,
        adrQuoteBasis: override.adrQuoteBasis ?? "unknown",
        sharesBasis: override.sharesBasis ?? "unknown",
      };
    }

    let scored = dedupeIdentityCandidates(candidates)
      .map((candidate) => {
        const evidence = evidenceFor(subject, candidate);
        return { ...candidate, ...scoreIdentityCandidate(evidence), evidence };
      })
      .sort(
        (a, b) =>
          candidateProviderPrecedence[a.provider] - candidateProviderPrecedence[b.provider] ||
          b.score - a.score ||
          a.providerId.localeCompare(b.providerId),
      );
    const selection = selectUnambiguousCandidate(scored);
    let accepted = selection.accepted;
    if (accepted && !accepted.cik && accepted.ticker) {
      const ticker = accepted.ticker.toUpperCase();
      const acceptedCandidate = accepted;
      const secMatches = scored.filter(
        (candidate) =>
          candidate.provider === "sec" &&
          Boolean(candidate.cik) &&
          candidate.ticker?.toUpperCase() === ticker &&
          namesStronglyMatch(acceptedCandidate.name, candidate.name) &&
          (acceptedCandidate.securityType === candidate.securityType ||
            acceptedCandidate.securityType === "other" ||
            candidate.securityType === "other"),
      );
      const uniqueCiks = [...new Set(secMatches.flatMap((candidate) => (candidate.cik ? [candidate.cik] : [])))];
      if (uniqueCiks.length === 1) {
        const secMatch = secMatches.find((candidate) => candidate.cik === uniqueCiks[0]);
        if (secMatch) {
          const enrichedAccepted = {
            ...acceptedCandidate,
            cik: secMatch.cik,
            cikSourceProviderId: secMatch.providerId,
          };
          accepted = enrichedAccepted;
          scored = scored.map((candidate) =>
            candidate.provider === enrichedAccepted.provider && candidate.providerId === enrichedAccepted.providerId
              ? enrichedAccepted
              : candidate,
          );
        }
      }
    }
    const review = selection.ambiguous || scored.some((candidate) => candidate.status === "review");
    return {
      status: accepted ? "resolved" : review ? "review" : "unresolved",
      accepted,
      candidates: scored,
      method:
        accepted?.provider === "openfigi"
          ? "openfigi"
          : accepted?.provider === "sec"
            ? "sec_ticker"
            : accepted
              ? "exact_isin"
              : "unresolved",
      locked: false,
      reason: accepted
        ? "deterministic_threshold_met"
        : selection.ambiguous
          ? "ambiguous_high_confidence_candidates"
          : review
            ? "manual_review_required"
            : "insufficient_evidence",
      adrRatio: null,
      adrQuoteBasis: "unknown",
      sharesBasis: "unknown",
    };
  }
}
