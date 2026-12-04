import { documentObservation } from "./document-observation.js";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { analysisMetricSpec } from "@robinhood-agent/shared";
import { D, contentHash, parsePublicFeed, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { Collector, assertedEvidence, prior } from "./collector.js";
import { collectRhjDocuments } from "./documents.js";
import { collectPublicLaunch } from "./launch.js";
import { collectPromotions } from "./markets.js";
import { loadAnalysisSourceRegistry, structuredAnalysisFactsSchema } from "./source-registry.js";
import { analysisHttp, AnalysisProviderError } from "./http.js";

export async function collectContext(context: AnalysisCollectorContext) {
  const c = new Collector("context", context),
    registry = await loadAnalysisSourceRegistry(context.sourceRegistry),
    env = getEnv();
  const binding = registry.assets.find(
    (a) => a.chainId === 4663 && a.address.toLowerCase() === context.target.addressLower,
  );
  if (binding) context.target.facets = [...new Set([...context.target.facets, ...binding.facets])];
  const sources = binding?.sources ?? [];
  for (const source of sources.slice(0, 12)) {
    context.signal.throwIfAborted();
    try {
      if (source.format === "github") {
        const u = new URL(source.url),
          parts = u.pathname.split("/").filter(Boolean);
        if (u.hostname !== "github.com" || parts.length !== 2 || parts.some((p) => !/^[\w.-]+$/.test(p)))
          throw new AnalysisProviderError("unverified_binding", "github");
        const headers = env.GITHUB_PUBLIC_READ_TOKEN ? { Authorization: `Bearer ${env.GITHUB_PUBLIC_READ_TOKEN}` } : {};
        const repoUrl = `https://api.github.com/repos/${parts.join("/")}`;
        const repo = await analysisHttp({
          provider: "github",
          url: new URL(repoUrl),
          schema: z.object({ private: z.literal(false), html_url: z.literal(source.url.replace(/\/$/, "")), pushed_at: z.string().nullable() }),
          headers,
          rate: 1,
          signal: context.signal,
          cacheSeconds: source.retainBody ? Math.min(source.cacheSeconds, 3600) : 0,
          operationVersion: `github-public-v2:${registry.version}:${contentHash(source)}`,
          sourceKind: "document",
        });
        if (repo.value.private) throw new AnalysisProviderError("unverified_binding", "github");
        const cutoff = Date.parse(context.cutoff);
        const since = new Date(cutoff - context.input.historyDays * 86400000).toISOString();
        const fetchSince = new Date(Math.floor(Date.parse(since) / 300_000) * 300_000).toISOString();
        const fetchUntil = new Date(Math.ceil(cutoff / 300_000) * 300_000).toISOString();
        const commits = await analysisHttp({
          provider: "github",
          url: new URL(`${repoUrl}/commits?per_page=100&since=${encodeURIComponent(fetchSince)}&until=${encodeURIComponent(fetchUntil)}`),
          schema: z
            .array(
              z.object({
                sha: z.string(),
                commit: z.object({ committer: z.object({ date: z.string().nullable() }).nullable() }),
              }),
            )
            .max(100),
          headers,
          rate: 1,
          signal: context.signal,
          cacheSeconds: source.retainBody ? Math.min(source.cacheSeconds, 300) : 0,
          operationVersion: `github-public-v2:${registry.version}:${contentHash(source)}`,
          sourceKind: "document",
        });
        const ev = c.add(commits.evidence);
        c.set("context.repository.commits", String(commits.value.filter(value => value.commit.committer?.date && value.commit.committer.date >= since && Date.parse(value.commit.committer.date) <= cutoff).length), ev, {
          ...(commits.value.length === 100 ? { partial: "pagination_incomplete" as const } : {}),
          flags: [`public repository commits in ${context.input.historyDays} days; not contract safety`],
        });
        if (repo.value.pushed_at && Date.parse(repo.value.pushed_at) <= cutoff) c.set("context.repository.latestCommit", repo.value.pushed_at, c.add(repo.evidence));
        const releases = await analysisHttp({
          provider: "github",
          url: new URL(`${repoUrl}/releases?per_page=100`),
          schema: z
            .array(z.object({ id: z.number().int(), draft: z.boolean(), published_at: z.iso.datetime().nullable() }))
            .max(100),
          headers,
          rate: 1,
          signal: context.signal,
          cacheSeconds: source.retainBody ? Math.min(source.cacheSeconds, 3600) : 0,
          operationVersion: `github-public-v2:${registry.version}:${contentHash(source)}`,
          sourceKind: "document",
        });
        c.set(
          "context.repository.releases",
          String(releases.value.filter((r) => !r.draft && r.published_at && r.published_at >= since && Date.parse(r.published_at) <= cutoff).length),
          c.add(releases.evidence),
          {
            ...(releases.value.length === 100 ? { partial: "pagination_incomplete" as const } : {}),
            flags: [`public releases published in ${context.input.historyDays} days; first 100 releases`],
          },
        );
        c.set("context.project.repository", source.url, ev);
        continue;
      }
      const observation = await documentObservation(context, source, registry.version, source.format === "document" ? 10 * 1024 * 1024 : 256 * 1024, source.format === "structured_facts" ? bytes => {
        const facts = structuredAnalysisFactsSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
        if (facts.address.toLowerCase() !== context.target.addressLower) throw new AnalysisProviderError("unverified_binding", "documents");
      } : undefined);
      const payloadHash = observation.hash, body = new TextDecoder().decode(observation.bytes);
      const ev = c.add(
        assertedEvidence(
          `document-${contentHash(source.id).slice(0, 24)}`,
          { sourceId: source.id, payloadHash, sourceVersion: registry.version },
          source.url,
          null,
          observation.observedAt,
        ),
      );
      ev.payloadHash = payloadHash;
      ev.sourceKind = "document";
      ev.exportAllowed = source.exportAllowed;
      ev.displayAllowed = source.displayAllowed;
      ev.summarizationAllowed = source.summarizationAllowed;
      ev.cacheSeconds = source.cacheSeconds;
      ev.originalEvidenceExpired = !observation.retained;
      ev.licensePolicyId = source.exportAllowed ? "reviewed-export-v1" : "reviewed-display-only-v1";
      c.rows.push({
        kind: "document",
        id: contentHash([source.id, payloadHash]),
        documentType: source.documentType,
        title: `${source.publisher} · ${source.documentType.replaceAll("_", " ")}`,
        url: source.url,
        publisher: source.publisher,
        publishedAt: null,
        retrievedAt: ev.observedAt,
        contentHash: payloadHash,
        verifiedBinding: true,
        excerpt: null,
        evidenceIds: [ev.id],
      });
      if (source.format === "structured_facts") {
        const facts = structuredAnalysisFactsSchema.parse(JSON.parse(body));
        if (facts.address.toLowerCase() !== context.target.addressLower)
          throw new AnalysisProviderError("unverified_binding", "documents");
        if (source.documentType === "market_snapshot" && facts.quote) {
          const quote = facts.quote,
            bid = new D(quote.bid),
            ask = new D(quote.ask),
            maximum = quote.maximumNotionalUsd === null ? null : new D(quote.maximumNotionalUsd);
          if (
            bid.gt(0) &&
            ask.gte(bid) &&
            facts.asOf <= quote.expiresAt &&
            Date.parse(facts.asOf) <= Date.now() + 60000
          ) {
            ev.sourceAsOf = facts.asOf;
            const prefix = quote.type === "rfq_indicative" ? "rfq" : "orderbook",
              options = {
                basis: `USD_per_${quote.exposure}; ${quote.venue}; ${quote.marketId}`,
                flags: [`Indicative source snapshot; expires=${quote.expiresAt}; not an executable order`],
              };
            c.set(`market.prices.${prefix}Bid`, quote.bid, ev, options);
            c.set(`market.prices.${prefix}Ask`, quote.ask, ev, options);
            if (Date.parse(quote.expiresAt) > Date.now() && maximum?.gt(0))
              for (const notional of ["100", "1000", "10000"]) {
                if (maximum.lt(notional)) continue;
                for (const side of ["buy", "sell"] as const) {
                  const price = side === "buy" ? ask : bid;
                  c.rows.push({
                    kind: "depth",
                    poolId: `${source.id}-${quote.marketId}`,
                    side,
                    notionalUsd: notional,
                    inputQuantity: side === "buy" ? notional : new D(notional).div(price).toFixed(),
                    outputQuantity: side === "buy" ? new D(notional).div(price).toFixed() : notional,
                    effectivePriceUsd: price.toFixed(),
                    impactPct: null,
                    quoteType: quote.type,
                    observedAt: facts.asOf,
                    feesIncluded: false,
                    gasUsd: null,
                    conditions: [
                      `USD_per_${quote.exposure}; indicative snapshot expires ${quote.expiresAt}`,
                      "Maximum notional is source reported; fees, user eligibility and execution are not established",
                    ],
                    evidenceIds: [ev.id],
                  });
                }
              }
          }
        }
        if (source.documentType === "sentiment" && facts.sentiment) {
          const dataset = facts.sentiment,
            observations = [...new Map(dataset.observations.map((o) => [o.id, o])).values()];
          if (Date.parse(dataset.windowEnd) > Date.now() + 60000)
            throw new AnalysisProviderError("schema_drift", "sentiment");
          const options = {
            basis: `vendor scored [-1,1]; equal-weight mean; ${dataset.windowStart}/${dataset.windowEnd}`,
            flags: [
              `model=${dataset.model}`,
              `method=${dataset.method}`,
              "Deduplicated vendor IDs; source filtering and bot limitations apply; not investor population sentiment",
            ],
          };
          ev.sourceAsOf = dataset.windowEnd;
          for (const [id, value] of Object.entries({
            provider: dataset.provider,
            method: `${dataset.method}; model=${dataset.model}; equal_weight_mean_v1`,
            language: dataset.language,
            sampleCount: String(observations.length),
            limitations: dataset.limitations,
          }))
            c.set(`context.sentiment.${id}`, value, ev, options);
          if (observations.length)
            c.set(
              "context.sentiment.score",
              observations
                .reduce((n, o) => n.plus(o.score), new D(0))
                .div(observations.length)
                .toFixed(),
              ev,
              options,
            );
        }
        if (facts.series && ["fund_facts", "fund_holdings", "product_terms"].includes(source.documentType))
          for (const series of facts.series)
            c.rows.push({ ...series, id: `${source.id}-${series.id}`.slice(0, 200), evidenceIds: [ev.id] });
        if (facts.fund && ["fund_facts", "fund_holdings"].includes(source.documentType))
          c.rows.push({
            kind: "fund",
            id: contentHash([source.id, facts.documentVersion, facts.fund]),
            ...facts.fund,
            evidenceIds: [ev.id],
          });
        ev.sourceAsOf = facts.asOf;
        ev.coverage.from = facts.asOf;
        ev.coverage.to = facts.asOf;
        for (const [id, value] of Object.entries(facts.facts)) {
          if (value === undefined || id.startsWith("context.sentiment.")) continue;
          const spec = analysisMetricSpec(id);
          if (!spec) continue;
          const allowed: Record<string, string[]> = {
            product_terms: ["stock_token.product."],
            audit: [
              "security.assessments.",
              "security.codeSignals.suspiciousAccounting",
              "security.codeSignals.arbitraryExecution",
            ],
            reserves: ["defi.stablecoin."],
            fund_facts: ["issuer.fund."],
            fund_holdings: ["issuer.fund."],
            filing: ["issuer.filings."],
            sentiment: ["context.sentiment."],
            allocation: [
              "supply.allocation.",
              "supply.vesting.",
              "supply.emissions.",
              "supply.current.circulatingTokens",
              "supply.current.freeFloatTokens",
            ],
            bridge: ["defi.wrapped.health", "defi.wrapped.latencySeconds"],
            governance: ["defi.governance."],
            announcement: ["context.project."],
            repository: ["context.repository."],
          };
          if (!(allowed[source.documentType] ?? []).some((prefix) => id.startsWith(prefix))) continue;
          if (source.documentType === "audit" && id.startsWith("security.codeSignals.")) {
            const hashes = [
              prior(context, "identity.contract.codeHash"),
              prior(context, "contract.verification.codeHash"),
            ].filter((hash): hash is string => typeof hash === "string");
            if (
              !hashes.length ||
              !hashes.every((hash) =>
                facts.reviewedCodeHashes?.some((reviewed) => reviewed.toLowerCase() === hash.toLowerCase()),
              )
            )
              continue;
          }
          if (["supply.current.circulatingTokens", "supply.current.freeFloatTokens"].includes(id) && !facts.methodology)
            continue;
          c.set(id, value, ev, {
            flags: [
              `issuer_or_licensed_source_assertion; document_version=${facts.documentVersion}`,
              ...(facts.methodology ? [`methodology=${facts.methodology.slice(0, 180)}`] : []),
              ...(Date.now() - Date.parse(facts.asOf) > source.maxAgeSeconds * 1000
                ? ["source_exceeds_reviewed_freshness_policy"]
                : []),
            ],
          });
        }
      } else if (source.format === "rss" || source.format === "atom") {
        const cutoff = Date.parse(context.cutoff);
        const start = cutoff - context.input.historyDays * 86_400_000;
        const items = parsePublicFeed(body).filter((item) => {
          const timestamp = Date.parse(item.publishedAt ?? item.updatedAt ?? "");
          return timestamp >= start && timestamp <= cutoff;
        });
        c.set("context.project.announcements", String(items.length), ev, {
          flags: ["deduplicated identity-bound feed items; uses update date when publication is absent"],
        });
        const latest = items
          .map((item) => item.updatedAt && Date.parse(item.updatedAt) <= cutoff ? item.updatedAt : item.publishedAt)
          .filter((t): t is string => t !== null)
          .sort()
          .at(-1);
        if (latest) c.set("context.project.latestAnnouncement", latest, ev);
        for (const item of items)
          c.rows.push({
            kind: "document",
            id: contentHash([source.id, item.id, item.updatedAt]),
            documentType: "announcement",
            title: item.title,
            url: item.url ?? source.url,
            publisher: source.publisher,
            publishedAt: item.publishedAt,
            retrievedAt: ev.observedAt,
            contentHash: contentHash(item),
            verifiedBinding: true,
            excerpt: source.exportAllowed ? item.excerpt : null,
            evidenceIds: [ev.id],
          });
      }
    } catch (error) {
      c.fail(error, "context.project");
    }
  }
  if (context.target.facets.includes("stock")) {
    try {
      await collectRhjDocuments(context, c);
    } catch (error) {
      c.fail(error, "context.project");
    }
  }
  try {
    await collectPublicLaunch(context, c);
  } catch {
    /* A failed strategy attestation never authenticates a claimed launch. */
  }
  try {
    await collectPromotions(context, c);
  } catch (error) {
    c.fail(error, "context.promotion");
  }
  return { ...c.result(sources.length ? "not_indexed" : "provider_not_configured"), target: context.target };
}
