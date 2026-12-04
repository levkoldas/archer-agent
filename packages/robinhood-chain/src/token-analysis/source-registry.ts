import { readFile } from "node:fs/promises";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import {
  analysisPublicUrlSchema,
  analysisMetricRegistry,
  analysisFundSchema,
  analysisSeriesSchema,
  analysisDecimalSchema,
} from "@robinhood-agent/shared";
const address = z.string().regex(/^0x[\da-fA-F]{40}$/);
const reviewed = { sourceUrl: analysisPublicUrlSchema, reviewedAt: z.iso.datetime() };
export const analysisSourceRegistrySchema = z
  .object({
    version: z.string().max(80),
    coingeckoNetwork: z
      .object({ id: z.string().regex(/^[a-z0-9_-]{1,80}$/), ...reviewed })
      .nullable()
      .default(null),
    assets: z
      .array(
        z.object({
          address,
          chainId: z.literal(4663),
          ...reviewed,
          facets: z
            .array(z.enum(["stock", "fund", "stablecoin", "wrapped", "vault", "governance", "launchpad"]))
            .max(7)
            .default([]),
          sources: z
            .array(
              z.object({
                id: z.string().max(80),
                url: analysisPublicUrlSchema,
                publisher: z.string().max(200),
                format: z.enum(["structured_facts", "rss", "atom", "github", "document"]),
                documentType: z.enum([
                  "product_terms",
                  "audit",
                  "reserves",
                  "fund_facts",
                  "fund_holdings",
                  "filing",
                  "announcement",
                  "repository",
                  "sentiment",
                  "allocation",
                  "bridge",
                  "governance",
                  "market_snapshot",
                ]),
                exportAllowed: z.boolean(),
                displayAllowed: z.boolean().default(true),
                summarizationAllowed: z.boolean().default(true),
                cacheSeconds: z.number().int().min(0).max(31536000).default(0),
                retainBody: z.boolean(),
                maxAgeSeconds: z.number().int().min(60).max(31536000),
                ...reviewed,
              }),
            )
            .max(20)
            .default([]),
          contracts: z
            .array(
              z.object({
                address,
                kind: z.enum([
                  "vesting_wallet",
                  "governor",
                  "bridge_escrow",
                  "treasury",
                  "locker",
                  "safe",
                  "timelock",
                  "meta_morpho_vault",
                ]),
                expectedCodeHash: z.string().regex(/^0x[\da-fA-F]{64}$/),
                sourceAsset: address.optional(),
                ...reviewed,
              }),
            )
            .max(32)
            .default([]),
          bridge: z
            .object({
              sourceChainId: z.literal(1),
              sourceAsset: address,
              sourceEscrow: address,
              expectedEscrowCodeHash: z.string().regex(/^0x[\da-fA-F]{64}$/),
              expectedRepresentationCodeHash: z.string().regex(/^0x[\da-fA-F]{64}$/),
              ...reviewed,
            })
            .optional(),
          lighter: z
            .object({
              marketId: z.string().max(80),
              network: z.enum(["mainnet", "testnet"]),
              quoteCurrency: z.literal("USD"),
              exposure: z.enum(["token", "underlying_share"]),
              fundingIntervalSeconds: z.number().int().positive().optional(),
              ...reviewed,
            })
            .optional(),
        }),
      )
      .max(10000),
  })
  .strict();
export type AnalysisSourceRegistry = z.infer<typeof analysisSourceRegistrySchema>;
export const analysisSentimentDatasetSchema = z
  .object({
    provider: z.string().min(1).max(80),
    model: z.string().min(1).max(80),
    method: z.string().min(1).max(120),
    language: z.string().min(1).max(40),
    windowStart: z.iso.datetime(),
    windowEnd: z.iso.datetime(),
    scoreScale: z.literal("negative_one_to_positive_one"),
    limitations: z.array(z.string().max(160)).min(1).max(10),
    observations: z
      .array(
        z.object({
          id: z.string().min(1).max(200),
          publishedAt: z.iso.datetime(),
          score: analysisDecimalSchema.refine(
            (v) => /^-?(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(v),
            "Expected score in [-1,1]",
          ),
        }),
      )
      .max(2000),
  })
  .strict()
  .refine(
    (s) =>
      s.windowStart < s.windowEnd &&
      s.observations.every((o) => o.publishedAt >= s.windowStart && o.publishedAt <= s.windowEnd),
    "Observation outside declared sentiment window",
  );
export const structuredAnalysisFactsSchema = z
  .object({
    chainId: z.literal(4663),
    address,
    asOf: z.iso.datetime(),
    documentVersion: z.string().max(120),
    methodology: z.string().min(10).max(500).optional(),
    reviewedCodeHashes: z
      .array(z.string().regex(/^0x[\da-fA-F]{64}$/))
      .min(1)
      .max(32)
      .optional(),
    quote: z
      .object({
        venue: z.string().max(80),
        marketId: z.string().max(80),
        type: z.enum(["rfq_indicative", "indicative_orderbook"]),
        currency: z.literal("USD"),
        exposure: z.enum(["token", "underlying_share"]),
        bid: analysisDecimalSchema,
        ask: analysisDecimalSchema,
        expiresAt: z.iso.datetime(),
        maximumNotionalUsd: analysisDecimalSchema.nullable(),
      })
      .optional(),
    sentiment: analysisSentimentDatasetSchema.optional(),
    series: z
      .array(analysisSeriesSchema.omit({ evidenceIds: true }))
      .max(4)
      .optional(),
    fund: analysisFundSchema.omit({ kind: true, id: true, evidenceIds: true }).optional(),
    facts: z.object(Object.fromEntries(analysisMetricRegistry.map((m) => [m.id, m.valueSchema.optional()]))).strict(),
  })
  .strict();
export async function loadAnalysisSourceRegistry(snapshot?: unknown): Promise<AnalysisSourceRegistry> {
  if (snapshot !== undefined) return analysisSourceRegistrySchema.parse(snapshot);
  try {
    const text = await readFile(getEnv().TOKEN_ANALYSIS_SOURCE_REGISTRY_PATH, "utf8");
    if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error("Source registry exceeds limit");
    return analysisSourceRegistrySchema.parse(JSON.parse(text));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { version: "unconfigured-v1", coingeckoNetwork: null, assets: [] };
    throw error;
  }
}
