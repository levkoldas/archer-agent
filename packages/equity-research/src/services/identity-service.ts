import type { EquityIdentityRepository, TokenIdentitySubject } from "../ports/repositories.js";
import type { OpenFigiClient } from "../providers/openfigi/client.js";
import { mapOpenFigiCandidates } from "../providers/openfigi/mapper.js";
import type { OpenFigiMappingJob } from "../providers/openfigi/types.js";
import type { EquityIdentityResolver } from "../identity/resolver.js";
import { normalizeIsin } from "../identity/normalizers.js";
import type { ResearchLogger } from "../ports/logger.js";

export class EquityIdentityService {
  constructor(
    private readonly repository: EquityIdentityRepository,
    private readonly resolver: EquityIdentityResolver,
    private readonly openFigi: OpenFigiClient | null,
    private readonly logger: ResearchLogger,
  ) {}

  async syncTokenUniverse(): Promise<{
    created: number;
    updated: number;
    pending: number;
    subjects: TokenIdentitySubject[];
  }> {
    const result = await this.repository.ensureTokenLinksFromRegistry();
    // The pending subject list is returned so the caller (processAssetSync)
    // can build identity-resolve batch jobs from it instead of re-running the
    // same 10k-row query a second time.
    const subjects = await this.repository.listTokenIdentitySubjects(["unresolved", "review"], 10_000);
    return { ...result, pending: subjects.length, subjects };
  }

  async resolveLinks(
    linkIds: readonly string[],
    actor = "worker",
    options: { freshMapping?: boolean } = {},
  ): Promise<
    Array<{
      linkId: string;
      status: string;
      securityId: string | null;
      expectedType: TokenIdentitySubject["expectedType"];
    }>
  > {
    const uniqueLinkIds = [...new Set(linkIds)].slice(0, 100);
    const subjects = await this.repository.getTokenIdentitySubjects(uniqueLinkIds);
    const [persistedByLink, secByLink] = await Promise.all([
      this.repository.listPersistedIdentityCandidatesForLinks(subjects.map((subject) => subject.linkId)),
      this.repository.listSecIdentityCandidatesForSubjects(subjects),
    ]);
    const contexts = subjects.map((subject) => ({
      subject,
      candidates: [
        ...(persistedByLink.get(subject.linkId) ?? []),
        ...(secByLink.get(subject.linkId) ?? []),
      ],
    }));
    const resolutions = contexts.map((context) => ({
      ...context,
      resolution: this.resolver.resolve(context.subject, context.candidates),
    }));
    if (this.openFigi) {
      const targets = resolutions.flatMap((context) => {
        if (context.resolution.locked || (context.resolution.accepted && !options.freshMapping)) return [];
        const isin = normalizeIsin(context.subject.isin);
        if (!isin) return [];
        const currency = context.subject.currency?.trim().toUpperCase();
        const job: OpenFigiMappingJob = {
          idType: "ID_ISIN",
          idValue: isin,
          ...(currency && /^[A-Z]{3}$/.test(currency) ? { currency } : {}),
          marketSecDes: "Equity",
        };
        return [{ context, job }];
      });
      if (targets.length > 0) {
        const response = await this.openFigi.map(targets.map(({ job }) => job), { fresh: options.freshMapping === true });
        targets.forEach(({ context, job }, index) => {
          const mapping = response[index];
          if (!mapping?.data?.length) return;
          context.candidates.push(...mapOpenFigiCandidates([job], [mapping], [context.subject.tokenSymbol]));
          context.resolution = this.resolver.resolve(context.subject, context.candidates);
        });
      }
    }
    const savedResolutions = await this.repository.saveIdentityResolutions(
      resolutions.map(({ subject, resolution }) => ({ linkId: subject.linkId, resolution, actor })),
    );
    return resolutions.map(({ subject }, index) => {
      const saved = savedResolutions[index];
      if (!saved) throw new Error(`Identity resolution for link ${subject.linkId} was not persisted`);
      this.logger.info(
        {
          linkId: subject.linkId,
          securityId: saved.securityId,
          rhjAssetId: subject.rhjAssetId,
          chainId: subject.chainId,
          tokenAddress: subject.tokenAddress,
          status: saved.status,
        },
        "equity identity resolution completed",
      );
      return { linkId: subject.linkId, ...saved, expectedType: subject.expectedType };
    });
  }
}
