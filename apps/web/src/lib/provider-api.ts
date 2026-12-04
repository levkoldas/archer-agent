import "server-only";

import { z } from "zod";
import {
  getEnv,
} from "@robinhood-agent/config";
import { STOCK_TOKEN_CHAIN_ID, resolveRhjStockTokenBySymbol } from "@robinhood-agent/db";
import {
  buildStockTokenRhjPriceResponse,
  buildStockTokenRhjPriceUniverseResponse,
  getCachedStocksOverview,
  getCachedStockTokenRhjPrice,
  getCachedStockTokenRhjPriceUniverse,
  getStockTokenDexChartPayload,
} from "@robinhood-agent/chain-service";
import {
  getChainStatus,
  listCorporateActions,
  listPendingCorporateActions,
  listStockTokens,
  robinhoodChainNetwork,
} from "@robinhood-agent/robinhood-chain";
import {
  NotFound,
  RhjPriceInitializing,
  type ResearchEnvelope,
  ValidationFailed,
  equityCompareInputSchema,
  equityCoverageTierSchema,
  equityScreenSchema,
  equitySecurityTypeSchema,
} from "@robinhood-agent/shared";
import { csvValues, parseResearchJson, parseResearchQuery } from "@/lib/equity-research-api";
import { equityResearchReads } from "@/lib/equity-research";
import { providerRequestId, requireProviderAuthorization, type ProviderScope } from "@/lib/provider-auth";
import { providerError } from "@/lib/provider-errors";
import { providerResearchResponse, providerResponse, type ProviderMetadata } from "@/lib/provider-response";

type RouteContext<T extends Record<string, string>> = { params: Promise<T> };
const symbolParamsSchema = z
  .object({
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|[.-](?=[A-Za-z0-9])){0,15}$/),
  })
  .strict();
const providerSecurityParamsSchema = z.object({ securityId: z.string().uuid() }).strict();
const searchQuerySchema = z
  .object({
    query: z.string().trim().max(120).default(""),
    coverage: csvValues.pipe(z.array(equityCoverageTierSchema).max(8).optional()),
    securityTypes: csvValues.pipe(z.array(equitySecurityTypeSchema).max(12).optional()),
    sectors: csvValues.pipe(z.array(z.string().min(1).max(100)).max(20).optional()),
    profitability: z.enum(["profitable", "unprofitable", "unknown"]).optional(),
    growth: z.enum(["growing", "contracting", "flat", "unknown"]).optional(),
    valuation: z.enum(["available", "unavailable"]).optional(),
    liquidity: z.enum(["healthy", "thin", "stale", "unavailable"]).optional(),
    freshness: z.enum(["fresh", "stale", "unknown"]).optional(),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
const financialsQuerySchema = z
  .object({
    statement: z.enum(["income", "balance", "cash_flow", "shares"]).default("income"),
    periodicity: z.enum(["quarter", "annual"]).default("quarter"),
    limit: z.coerce.number().int().min(1).max(20).default(12),
    currency: z.literal("reported").default("reported"),
  })
  .strict();
const filingsQuerySchema = z
  .object({
    forms: csvValues.pipe(z.array(z.string().min(1).max(20)).max(20).optional()),
    category: z.enum(["fundamentals", "material_event", "proxy", "insider", "fund", "other"]).optional(),
    year: z.coerce.number().int().min(1900).max(2200).optional(),
    query: z.string().trim().max(120).optional(),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
  })
  .strict();
const excerptQuerySchema = z
  .object({
    query: z.string().trim().min(2).max(200).optional(),
    chunkId: z.string().uuid().optional(),
    filingId: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(12).default(8),
  })
  .strict()
  .superRefine((input, context) => {
    if (!input.query && !input.chunkId)
      context.addIssue({ code: "custom", path: ["query"], message: "Provide a search query or stable chunk ID" });
  });
const eventQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();
const peersQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(25).default(10) }).strict();
const actionsQuerySchema = z
  .object({
    pendingOnly: z
      .enum(["true", "false", "1", "0"])
      .default("false")
      .transform((value) => value === "true" || value === "1"),
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|[.-](?=[A-Za-z0-9])){0,15}$/)
      .transform((value) => value.toUpperCase())
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export async function providerContract(request: Request): Promise<Response> {
  return withData(request, "market:read", () =>
    Promise.resolve({ provider: "archer-agent", apiVersion: "v1", schemaVersion: 1 }),
  );
}

export async function providerStocks(request: Request): Promise<Response> {
  return withData(
    request,
    "market:read",
    async () => {
      const payload = await getCachedStocksOverview(STOCK_TOKEN_CHAIN_ID);
      return payload;
    },
    marketMetadata("archer_stock_token_registry"),
  );
}

export async function providerStockPrices(request: Request): Promise<Response> {
  return withData(
    request,
    "market:read",
    async () => {
      const universe = await getCachedStockTokenRhjPriceUniverse(STOCK_TOKEN_CHAIN_ID);
      if (!universe) throw new RhjPriceInitializing("Robinhood RHJ price data is not currently available.");
      return buildStockTokenRhjPriceUniverseResponse(universe);
    },
    marketMetadata("robinhood_rhj_rest"),
  );
}

export async function providerStockPrice(
  request: Request,
  context: RouteContext<{ symbol: string }>,
): Promise<Response> {
  return withData(
    request,
    "market:read",
    async () => {
      const { symbol } = symbolParamsSchema.parse(await context.params);
      const upperSymbol = symbol.toUpperCase();
      const token = await resolveRhjStockTokenBySymbol(STOCK_TOKEN_CHAIN_ID, upperSymbol);
      if (!token) throw new NotFound("Stock Token was not found in the canonical registry");
      const snapshot = await getCachedStockTokenRhjPrice(STOCK_TOKEN_CHAIN_ID, upperSymbol);
      if (snapshot?.tokenAddress.toLowerCase() !== token.tokenAddress.toLowerCase())
        throw new RhjPriceInitializing(`Robinhood RHJ price data is not currently available for ${upperSymbol}.`);
      return buildStockTokenRhjPriceResponse(token, snapshot);
    },
    marketMetadata("robinhood_rhj_rest"),
  );
}

export async function providerStockChart(
  request: Request,
  context: RouteContext<{ symbol: string }>,
): Promise<Response> {
  return withData(
    request,
    "market:read",
    async () => {
      const { symbol } = symbolParamsSchema.parse(await context.params);
      const upperSymbol = symbol.toUpperCase();
      const payload = await getStockTokenDexChartPayload(STOCK_TOKEN_CHAIN_ID, upperSymbol);
      if (!payload) throw new NotFound("Stock Token was not found in the canonical registry");
      return payload;
    },
    marketMetadata("sampled_dexscreener_execution_price"),
  );
}

export async function providerResearchSearch(request: Request): Promise<Response> {
  return withResearch(request, async () =>
    equityResearchReads.universe(parseResearchQuery(request, searchQuerySchema)),
  );
}

export async function providerResearchOverview(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () => {
    const { securityId } = providerSecurityParamsSchema.parse(await context.params);
    return equityResearchReads.overview(securityId, null);
  });
}

export async function providerResearchFinancials(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () => {
    const { securityId } = providerSecurityParamsSchema.parse(await context.params);
    const query = parseResearchQuery(request, financialsQuerySchema);
    return equityResearchReads.financials(securityId, {
      statement: query.statement,
      periodicity: query.periodicity,
      limit: query.limit,
    });
  });
}

export async function providerResearchMetrics(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () =>
    equityResearchReads.metrics(providerSecurityParamsSchema.parse(await context.params).securityId),
  );
}

export async function providerResearchFilings(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () => {
    const { securityId } = providerSecurityParamsSchema.parse(await context.params);
    const input = parseResearchQuery(request, filingsQuerySchema);
    return equityResearchReads.filings(securityId, {
      limit: input.limit,
      ...(input.forms === undefined ? {} : { forms: input.forms }),
      ...(input.category === undefined ? {} : { category: input.category }),
      ...(input.year === undefined ? {} : { year: input.year }),
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    });
  });
}

export async function providerResearchExcerpt(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () => {
    const { securityId } = providerSecurityParamsSchema.parse(await context.params);
    const input = parseResearchQuery(request, excerptQuerySchema);
    return equityResearchReads.filingExcerpts(securityId, {
      limit: input.limit,
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.chunkId === undefined ? {} : { chunkId: input.chunkId }),
      ...(input.filingId === undefined ? {} : { filingId: input.filingId }),
    });
  });
}

export async function providerResearchEvents(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () => {
    const { securityId } = providerSecurityParamsSchema.parse(await context.params);
    return equityResearchReads.events(securityId, parseResearchQuery(request, eventQuerySchema).limit);
  });
}

export async function providerResearchCompare(request: Request): Promise<Response> {
  return withResearch(request, async () => {
    const input = await parseResearchJson(request, equityCompareInputSchema);
    if (input.securityIds.length > getEnv().EQUITY_RESEARCH_MAX_COMPARE_SECURITIES)
      throw new ValidationFailed("Compare exceeds the configured security limit");
    return equityResearchReads.compare(input);
  });
}

export async function providerResearchScreen(request: Request): Promise<Response> {
  return withResearch(request, async () => {
    const input = await parseResearchJson(request, equityScreenSchema);
    if (input.limit > getEnv().EQUITY_RESEARCH_MAX_SCREEN_RESULTS)
      throw new ValidationFailed("Screen exceeds the configured result limit");
    return equityResearchReads.screen(input);
  });
}

export async function providerResearchPeers(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () => {
    const { securityId } = providerSecurityParamsSchema.parse(await context.params);
    return equityResearchReads.peers(securityId, parseResearchQuery(request, peersQuerySchema).limit);
  });
}

export async function providerResearchSources(
  request: Request,
  context: RouteContext<{ securityId: string }>,
): Promise<Response> {
  return withResearch(request, async () =>
    equityResearchReads.sources(providerSecurityParamsSchema.parse(await context.params).securityId),
  );
}

export async function providerChainStatus(request: Request): Promise<Response> {
  return withData(
    request,
    "chain:read",
    async () => getChainStatus(robinhoodChainNetwork()),
    marketMetadata("robinhood_chain_rpc"),
  );
}

export async function providerChainStockTokens(request: Request): Promise<Response> {
  return withData(
    request,
    "chain:read",
    async () => {
      const network = robinhoodChainNetwork();
      const tokens = await listStockTokens(network);
      return {
        chainId: network.id,
        generatedAt: new Date().toISOString(),
        tokens: tokens.map((token) => ({
          uid: token.uid,
          symbol: token.symbol,
          name: token.name,
          status: token.status,
          logo: token.logo ?? null,
          currentMultiplier: token.currentMultiplier?.toFixed() ?? null,
          pendingMultiplier: token.pendingMultiplier?.toFixed() ?? null,
          pendingMultiplierEffectiveAt: token.pendingMultiplierEffectiveAt,
          deployments: token.deployments,
          tradingCapabilities: token.tradingCapabilities,
        })),
      };
    },
    marketMetadata("archer_stock_token_registry"),
  );
}

export async function providerChainCorporateActions(request: Request): Promise<Response> {
  return withData(
    request,
    "chain:read",
    async () => {
      const input = parseResearchQuery(request, actionsQuerySchema);
      const listActions = input.pendingOnly ? listPendingCorporateActions : listCorporateActions;
      const actions = await listActions(input.symbol, input.limit, STOCK_TOKEN_CHAIN_ID);
      return { corporateActions: actions };
    },
    marketMetadata("archer_corporate_action_registry"),
  );
}

async function withData(
  request: Request,
  scope: ProviderScope,
  operation: () => Promise<unknown>,
  metadata: ProviderMetadata = {},
): Promise<Response> {
  let requestId = providerRequestId(request);
  try {
    const principal = await requireProviderAuthorization(request, scope);
    requestId = principal.requestId;
    const result = await operation();
    // Cache-hit branches return a pre-serialized Response; pass it through,
    // attaching the authorized request id exactly like providerResponse would.
    if (result instanceof Response) {
      if (requestId && !result.headers.has("x-request-id")) result.headers.set("x-request-id", requestId);
      return result;
    }
    return providerResponse(result, metadata, requestId);
  } catch (error) {
    return providerError(error, requestId);
  }
}

async function withResearch<T>(request: Request, operation: () => Promise<ResearchEnvelope<T>>): Promise<Response> {
  let requestId = providerRequestId(request);
  try {
    const principal = await requireProviderAuthorization(request, "research:read");
    requestId = principal.requestId;
    return providerResearchResponse(await operation(), requestId);
  } catch (error) {
    return providerError(error, requestId);
  }
}

function marketMetadata(provider: string): ProviderMetadata {
  return { sources: [{ id: provider, provider, label: provider.replaceAll("_", " ") }], warnings: [] };
}

