import { createHash } from "node:crypto";
import { z } from "zod";
import { DEFAULT_ROBINHOOD_MCP_URL, MCP_LIMITS } from "@robinhood-agent/config";
import { mcpAuthTypeSchema, mcpCatalogKeySchema } from "./schemas.js";

const catalogEntrySchema = z
  .object({
    key: mcpCatalogKeySchema,
    revision: z.string().min(1),
    driver: z.enum(["robinhood", "generic"]),
    displayName: z.string(),
    publisher: z.string(),
    indicator: z.enum(["official_domain", "archer_reviewed"]),
    purpose: z.string(),
    category: z.string(),
    dataAccessSummary: z.string(),
    disclosure: z.string(),
    endpointUrl: z.url(),
    officialDomains: z.array(z.string().min(1)).min(1),
    authTypes: z.array(mcpAuthTypeSchema).min(1),
    defaultAuthType: mcpAuthTypeSchema,
    allowedTools: z.array(z.string()),
    blockedTools: z.record(z.string(), z.string().min(1)),
    oauth: z
      .object({
        issuer: z.url(),
        resource: z.url(),
        scopes: z.array(z.string()),
      })
      .optional(),
    sameOriginRedirects: z.number().int().min(0).max(MCP_LIMITS.curatedRedirects).default(0),
    enabledByDefault: z.literal(false),
    // Source-controlled identity expectations (C-10): a catalog entry never
    // means "approve whatever this URL serves". Any mismatch changes status to
    // needs_review/error instead of silently inheriting approval.
    expectedServerNames: z.array(z.string().min(1)).max(8).optional(),
    expectedServerVersions: z.array(z.string().min(1)).max(8).optional(),
    supportedProtocolVersions: z.array(z.string().min(1)).max(8).optional(),
    allowedPrimitives: z.array(z.enum(["tools", "resources", "prompts"])).max(8).default(["tools"]),
    deprecation: z
      .object({
        supersededBy: z.string().min(1).optional(),
        deprecationNotice: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .superRefine((entry, ctx) => {
    const endpoint = new URL(entry.endpointUrl);
    const hostname = endpoint.hostname.toLowerCase();
    const official = entry.officialDomains.some((domain) => {
      const normalized = domain.toLowerCase();
      return hostname === normalized || hostname.endsWith(`.${normalized}`);
    });
    if (!official || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endpointUrl"],
        message: "Catalog endpoints must be credential-free URLs on a declared official domain",
      });
    }
    if (!entry.authTypes.includes(entry.defaultAuthType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultAuthType"],
        message: "The default authentication type must be supported by the entry",
      });
    }
    if (new Set(entry.authTypes).size !== entry.authTypes.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["authTypes"],
        message: "Authentication types must be unique",
      });
    }
    if (new Set(entry.allowedTools).size !== entry.allowedTools.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["allowedTools"], message: "Allowed tools must be unique" });
    }
    if (entry.allowedTools.some((tool) => tool in entry.blockedTools)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["blockedTools"],
        message: "A catalog tool cannot be both allowed and blocked",
      });
    }
    if (entry.driver === "generic" && entry.authTypes.includes("oauth2") && !entry.oauth) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["oauth"],
        message: "Generic OAuth catalog entries require reviewed issuer and resource metadata",
      });
    }
    if (entry.oauth && new URL(entry.oauth.resource).origin !== endpoint.origin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["oauth", "resource"],
        message: "The OAuth resource must cover the catalog endpoint origin",
      });
    }
    if ((entry.key === "robinhood_trading") !== (entry.driver === "robinhood")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["driver"],
        message: "Only the Robinhood catalog entry may use the specialized brokerage driver",
      });
    }
  });

export type McpCatalogEntry = z.infer<typeof catalogEntrySchema>;

const catalogSchema = catalogEntrySchema
  .array()
  .refine(
    (catalog) => new Set(catalog.map((entry) => entry.key)).size === catalog.length,
    "Catalog keys must be unique",
  );

const entries = catalogSchema.parse([
  {
    key: "robinhood_trading",
    revision: "robinhood-trading-v1",
    driver: "robinhood",
    displayName: "Robinhood Trading",
    publisher: "Robinhood",
    indicator: "official_domain",
    purpose: "Brokerage accounts, portfolio, market data, watchlists, scanners, and application-controlled trading.",
    category: "Brokerage",
    dataAccessSummary:
      "Read access in chat; every financial action remains behind Archer policy and approval wrappers.",
    disclosure:
      "Robinhood receives the exact arguments needed for reviewed brokerage reads. Financial actions continue through Archer-owned previews and approvals.",
    endpointUrl: DEFAULT_ROBINHOOD_MCP_URL,
    officialDomains: ["agent.robinhood.com", "robinhood.com"],
    authTypes: ["oauth2"],
    defaultAuthType: "oauth2",
    allowedTools: [],
    blockedTools: {},
    sameOriginRedirects: 1,
    enabledByDefault: false,
  },
  {
    key: "coingecko",
    revision: "coingecko-reviewed-v1",
    driver: "generic",
    displayName: "CoinGecko Market Data",
    publisher: "CoinGecko",
    indicator: "archer_reviewed",
    purpose: "Crypto prices, token metadata, market data, and onchain data.",
    category: "Market data",
    dataAccessSummary: "Read-only documentation lookup and CoinGecko data queries.",
    disclosure:
      "CoinGecko receives generated query parameters. Its broad sandboxed execute tool can perform multiple provider-side read operations in one call.",
    endpointUrl: "https://mcp.api.coingecko.com/mcp",
    officialDomains: ["mcp.api.coingecko.com", "coingecko.com"],
    authTypes: ["none"],
    defaultAuthType: "none",
    allowedTools: ["search_docs", "execute"],
    blockedTools: {},
    sameOriginRedirects: 1,
    enabledByDefault: false,
  },
  {
    key: "dune",
    revision: "dune-reviewed-v1",
    driver: "generic",
    displayName: "Dune Analytics",
    publisher: "Dune",
    indicator: "archer_reviewed",
    purpose: "Blockchain datasets, query results, dashboards, and usage information.",
    category: "Onchain analytics",
    dataAccessSummary:
      "Dune OAuth grants its full MCP scope, but Archer exposes only reviewed search, retrieval, dashboard, result, and usage reads; all credit-consuming execution and mutation tools are blocked.",
    disclosure:
      "Dune receives arguments for approved reads. Query execution, SQL generation, paid refreshes, and content mutations are not exposed to the model.",
    endpointUrl: "https://api.dune.com/mcp/v1",
    officialDomains: ["api.dune.com", "dune.com"],
    authTypes: ["oauth2", "api_key_header"],
    defaultAuthType: "oauth2",
    allowedTools: [
      "searchDocs",
      "searchTables",
      "listBlockchains",
      "searchTablesByContractAddress",
      "getTableSize",
      "getDuneQuery",
      "getExecutionResults",
      "listMaterializedViews",
      "getMaterializedView",
      "getVisualization",
      "listQueryVisualizations",
      "getDashboard",
      "getUsage",
    ],
    blockedTools: {
      createDuneQuery: "Creates a saved query.",
      updateDuneQuery: "Mutates a saved query.",
      executeQueryById: "Starts paid query execution and may consume credits.",
      createMaterializedView: "Creates a materialized view and may schedule paid work.",
      refreshMaterializedView: "Triggers paid query execution.",
      updateMaterializedView: "Mutates performance or refresh settings.",
      deleteMaterializedView: "Deletes a materialized view.",
      generateVisualization: "Creates a visualization.",
      updateVisualization: "Mutates a visualization.",
      deleteVisualization: "Deletes a visualization.",
      createDashboard: "Creates a dashboard.",
      updateDashboard: "Mutates a dashboard.",
      archiveDashboard: "Archives a dashboard.",
    },
    oauth: {
      issuer: "https://dune.com/oauth/mcp",
      resource: "https://api.dune.com",
      scopes: ["mcp:dune:full"],
    },
    sameOriginRedirects: 1,
    enabledByDefault: false,
  },
]);

export const MCP_CATALOG: readonly McpCatalogEntry[] = Object.freeze(entries);
export const MCP_CATALOG_REVISION = createHash("sha256").update(JSON.stringify(entries)).digest("hex");

export function getCatalogEntry(key: string): McpCatalogEntry | undefined {
  return MCP_CATALOG.find((entry) => entry.key === key);
}

export function isCurrentCatalogBinding(connection: {
  catalogKey: string | null;
  catalogRevision: string;
  endpointUrl: string;
}): boolean {
  if (!connection.catalogKey) return true;
  const entry = getCatalogEntry(connection.catalogKey);
  return (
    entry?.driver === "generic" &&
    connection.catalogRevision === entry.revision &&
    connection.endpointUrl === new URL(entry.endpointUrl).href
  );
}
