import { z } from "zod";
import {
  ARCHER_HOLDER_MIN_BALANCE,
  ARCHER_TOKEN_ADDRESS,
  ARCHER_TOKEN_DECIMALS,
  getEnv,
} from "@robinhood-agent/config";
import { ARCHER_HOLDER_TIERS } from "@/lib/archer-holder-tiers";
import { GITHUB_URL, X_URL } from "@/lib/project-links";

const MESH_CATALOG_SCHEMA_ID = "archer.mesh.catalog.v1" as const;
const MESH_INDEX_SCHEMA_ID = "archer.mesh.index.v1" as const;

const meshAccessSchema = z.enum([
  "public",
  "signed_in",
  "signed_in_linked_wallet",
  "signed_in_connected_brokerage",
]);

const meshSideEffectsSchema = z.enum(["none", "read", "preview_only", "human_approval_required"]);

const meshCapabilitySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  access: meshAccessSchema,
  sideEffects: meshSideEffectsSchema,
});

const meshCatalogSchema = z.object({
  schema: z.literal(MESH_CATALOG_SCHEMA_ID),
  generatedAt: z.iso.datetime(),
  payment: z.literal("free"),
  product: z.object({
    id: z.literal("archer"),
    name: z.string(),
    tagline: z.string(),
    summary: z.string(),
    urls: z.object({
      site: z.url(),
      app: z.url(),
      docs: z.url(),
      github: z.url(),
      x: z.url(),
      catalog: z.url(),
      openapi: z.url(),
    }),
  }),
  mesh: z.object({
    partner: z.literal("MeshGateway"),
    intendedUse: z.string(),
    register: z.object({
      productType: z.literal("api_proxy"),
      upstreamUrl: z.url(),
      price: z.literal("free"),
      notes: z.array(z.string()),
    }),
  }),
  accessModel: z.object({
    thisDocument: z.literal("unauthenticated"),
    guest: z.string(),
    signedIn: z.string(),
    brokerage: z.string(),
    chainWallet: z.string(),
  }),
  capabilities: z.array(meshCapabilitySchema).min(1),
  boundaries: z.array(z.string()).min(1),
  notOfferedHere: z.array(z.string()).min(1),
  token: z.object({
    symbol: z.literal("$ARCHER"),
    chain: z.literal("Robinhood Chain"),
    chainId: z.literal(4663),
    contract: z.string(),
    decimals: z.number().int(),
    holderThreshold: z.string(),
    tiers: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        minTokens: z.number().int(),
        perks: z.array(z.string()),
      }),
    ),
  }),
});

const meshIndexSchema = z.object({
  schema: z.literal(MESH_INDEX_SCHEMA_ID),
  product: z.literal("Archer Agent"),
  payment: z.literal("free"),
  intendedUse: z.string(),
  documents: z.object({
    capabilities: z.url(),
    openapi: z.url(),
  }),
  registerWithMesh: z.object({
    productType: z.literal("api_proxy"),
    upstreamUrl: z.url(),
    price: z.literal("free"),
  }),
});

type MeshCatalog = z.infer<typeof meshCatalogSchema>;
type MeshIndex = z.infer<typeof meshIndexSchema>;

function catalogOrigins() {
  const env = getEnv();
  const site = new URL(env.SITE_ORIGIN).origin;
  const app = new URL(env.APP_ORIGIN).origin;
  return {
    site,
    app,
    catalog: `${site}/api/mesh/capabilities`,
    openapi: `${site}/api/mesh/openapi.json`,
    upstream: `${site}/api/mesh`,
  };
}

function meshPublicHeaders(contentType = "application/json; charset=utf-8"): Headers {
  return new Headers({
    "content-type": contentType,
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-headers": "Accept, Content-Type",
    "access-control-max-age": "86400",
    "cache-control": "public, max-age=300, stale-while-revalidate=3600",
  });
}

export function meshOptionsResponse(): Response {
  return new Response(null, { status: 204, headers: meshPublicHeaders() });
}

export function meshJsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: meshPublicHeaders() });
}

export function buildMeshIndex(): MeshIndex {
  const origins = catalogOrigins();
  return meshIndexSchema.parse({
    schema: MESH_INDEX_SCHEMA_ID,
    product: "Archer Agent",
    payment: "free",
    intendedUse:
      "Public discovery document for a Mesh IBAM merchant listing. Mesh can proxy this prefix; Archer does not charge for it.",
    documents: {
      capabilities: origins.catalog,
      openapi: origins.openapi,
    },
    registerWithMesh: {
      productType: "api_proxy",
      upstreamUrl: origins.upstream,
      price: "free",
    },
  });
}

export function buildMeshCatalog(): MeshCatalog {
  const origins = catalogOrigins();
  return meshCatalogSchema.parse({
    schema: MESH_CATALOG_SCHEMA_ID,
    generatedAt: new Date().toISOString(),
    payment: "free",
    product: {
      id: "archer",
      name: "Archer Agent",
      tagline: "Agentic execution on Robinhood Chain",
      summary:
        "Archer is a single predefined trading agent over application-owned services. Guests can ask market and Robinhood Chain questions. Signed-in users get persistent chat, equity research, Robinhood Chain reads and quotes, and optional Robinhood brokerage context. Trades and onchain actions become inspectable previews; the model cannot place or cancel orders, and a human approval (or a stored deterministic automation) is required before money moves.",
      urls: {
        site: origins.site,
        app: origins.app,
        docs: `${origins.site}/docs`,
        github: GITHUB_URL,
        x: X_URL,
        catalog: origins.catalog,
        openapi: origins.openapi,
      },
    },
    mesh: {
      partner: "MeshGateway",
      intendedUse:
        "Let Mesh IBAM list Archer as a merchant by fetching this free catalog. Mesh creates the merchant record and optional 402 wrapper. This path never executes trades, signs wallets, or returns account data.",
      register: {
        productType: "api_proxy",
        upstreamUrl: origins.upstream,
        price: "free",
        notes: [
          "Register upstreamUrl as the Mesh api_proxy target. Path /capabilities is the capability catalog; /openapi.json is the OpenAPI 3.1 discovery document.",
          "Leave price at free. Do not put HTTP 402 in front of this prefix unless Mesh later agrees a paid product with Archer.",
          "Product chat, brokerage, and chain execution stay on Archer origins. Do not proxy /api/chat or brokerage routes through Mesh.",
        ],
      },
    },
    accessModel: {
      thisDocument: "unauthenticated",
      guest:
        "Public guest chat on the marketing site. Education and concept answers only. No live brokerage tools, no account data, no trade preview or placement.",
      signedIn:
        "Saved conversations, equity research, Robinhood Chain market data, and (when a wallet is linked) inspectable chain-action proposals.",
      brokerage:
        "Optional. User authorizes Robinhood through OAuth. Archer never collects a brokerage password. Portfolio, orders, watchlists, and scans require a healthy connected session.",
      chainWallet:
        "Optional. Linked EVM wallet on Robinhood Chain. Reads and quotes do not need brokerage. Signing and broadcast stay in the user's wallet; Archer only prepares proposals.",
    },
    capabilities: [
      {
        id: "guest_chat",
        title: "Guest research chat",
        description:
          "Ask about companies, market concepts, and Robinhood Chain ideas without an account. Guest sessions are temporary and have no live quotes, portfolio, or trading tools.",
        access: "public",
        sideEffects: "none",
      },
      {
        id: "signed_in_agent",
        title: "Account-aware agent",
        description:
          "One conversation that can use application tools for research, chain data, and (when connected) brokerage context. The model only acts through those tools.",
        access: "signed_in",
        sideEffects: "read",
      },
      {
        id: "equity_research",
        title: "Equity research",
        description:
          "Issuer identity, SEC filings, normalized statements, derived metrics, screener, comparisons, peers, and source-grounded excerpts. Read-only. No target prices or recommendations. Does not require a Robinhood brokerage connection.",
        access: "signed_in",
        sideEffects: "read",
      },
      {
        id: "robinhood_chain_market_data",
        title: "Robinhood Chain and Stock Token data",
        description:
          "Stock Token identity, RHJ reference quotes, separate DEX execution-market prices, liquidity, and charts. RHJ and DEX prices are never mixed. Chain reads do not require a brokerage account.",
        access: "signed_in",
        sideEffects: "read",
      },
      {
        id: "chain_quotes_and_proposals",
        title: "Onchain quotes and action proposals",
        description:
          "Swap, transfer, and related quotes become an inspectable proposal the user signs in their wallet. Archer never signs, broadcasts, or increases allowances itself.",
        access: "signed_in_linked_wallet",
        sideEffects: "preview_only",
      },
      {
        id: "brokerage_portfolio",
        title: "Robinhood brokerage context",
        description:
          "Positions, buying power, orders, watchlists, and scans after the user connects Robinhood. Current balances and quotes are retrieved, not remembered.",
        access: "signed_in_connected_brokerage",
        sideEffects: "read",
      },
      {
        id: "trade_preview_and_approval",
        title: "Inspectable brokerage order flow",
        description:
          "A trade request becomes a policy-checked preview (instrument, side, quantity, order type, notional, expiry). Default policy is confirm-all. Application-owned code places once and reconciles; the model never calls raw place or cancel.",
        access: "signed_in_connected_brokerage",
        sideEffects: "human_approval_required",
      },
      {
        id: "automations",
        title: "Deterministic automations",
        description:
          "Natural language is parsed once into a stored rule. Workers evaluate schedules and price conditions without inventing new instructions. Execution still hits the same policy and approval boundaries.",
        access: "signed_in",
        sideEffects: "human_approval_required",
      },
      {
        id: "holder_perks",
        title: "$ARCHER holder tiers",
        description:
          "Holding $ARCHER on Robinhood Chain unlocks queue priority and agent headroom. Linking a wallet is required to verify a balance. This is membership, not a Mesh payment rail.",
        access: "signed_in_linked_wallet",
        sideEffects: "none",
      },
    ],
    boundaries: [
      "This Mesh catalog is free, unauthenticated, and has no financial side effects.",
      "Guest mode cannot preview, approve, or place trades and has no live account tools.",
      "Robinhood stays the brokerage account layer. Archer never collects a brokerage password.",
      "The language model never receives raw place-order or cancel-order brokerage tools.",
      "Policy, preview hashes, idempotency, and reconciliation sit outside the model.",
      "Ambiguous placement results are reconciled, never blindly retried.",
      "Onchain execution requires the user's wallet. Archer prepares proposals only.",
      "Stock Token RHJ reference quotes and DEX pool prices are labeled separately.",
      "Equity research cites indexed sources and does not invent metrics, target prices, or recommendations.",
    ],
    notOfferedHere: [
      "Unauthenticated or Mesh-paid trade execution",
      "Proxying Archer chat, brokerage, or chain-action APIs through this prefix",
      "Guest live quotes, portfolio, or order state",
      "A second agent, agent builder, or plugin marketplace",
      "Raw brokerage credentials, API keys, or wallet seed material",
    ],
    token: {
      symbol: "$ARCHER",
      chain: "Robinhood Chain",
      chainId: 4663,
      contract: ARCHER_TOKEN_ADDRESS,
      decimals: ARCHER_TOKEN_DECIMALS,
      holderThreshold: ARCHER_HOLDER_MIN_BALANCE,
      tiers: ARCHER_HOLDER_TIERS.map((tier) => ({
        id: tier.id,
        label: tier.label,
        minTokens: tier.minTokens,
        perks: [...tier.perks],
      })),
    },
  });
}

export function buildMeshOpenApiDocument(): Record<string, unknown> {
  const catalog = buildMeshCatalog();
  const origins = catalogOrigins();
  return {
    openapi: "3.1.0",
    info: {
      title: catalog.product.name,
      summary: catalog.product.tagline,
      description: [
        catalog.product.summary,
        catalog.mesh.intendedUse,
        "Payment: free. Routes in this document have no x-payment-info offers.",
      ].join("\n\n"),
      version: "1.0.0",
      contact: {
        name: "Archer Agent",
        url: catalog.product.urls.site,
      },
      license: {
        name: "Product terms",
        url: catalog.product.urls.docs,
      },
    },
    externalDocs: {
      description: "Archer documentation",
      url: catalog.product.urls.docs,
    },
    servers: [
      {
        url: origins.upstream,
        description: "Public Mesh catalog on the Archer site origin",
      },
    ],
    tags: [
      { name: "discovery", description: "Free, unauthenticated merchant discovery" },
    ],
    paths: {
      "/": {
        get: {
          tags: ["discovery"],
          operationId: "getMeshIndex",
          summary: "Catalog index",
          description: "Links to the capability catalog and OpenAPI document. Free. No authentication.",
          responses: {
            "200": {
              description: "Index document",
              content: {
                "application/json": {
                  schema: { type: "object" },
                },
              },
            },
          },
        },
      },
      "/capabilities": {
        get: {
          tags: ["discovery"],
          operationId: "getArcherCapabilities",
          summary: "What Archer can do",
          description:
            "Machine-readable product catalog for Mesh IBAM. Describes guest vs signed-in surfaces, research, Robinhood Chain, brokerage, approvals, and explicit non-goals. Free. No authentication. No account data.",
          responses: {
            "200": {
              description: "Archer capability catalog",
              content: {
                "application/json": {
                  schema: { type: "object" },
                },
              },
            },
          },
        },
      },
      "/openapi.json": {
        get: {
          tags: ["discovery"],
          operationId: "getMeshOpenApi",
          summary: "OpenAPI 3.1 for this prefix",
          description: "Discovery document Mesh can crawl. Paid Mesh merchants usually add x-payment-info.offers; these routes are free and omit that extension.",
          responses: {
            "200": {
              description: "OpenAPI 3.1 document",
              content: {
                "application/json": {
                  schema: { type: "object" },
                },
              },
            },
          },
        },
      },
    },
  };
}
