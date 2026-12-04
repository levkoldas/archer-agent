import { z } from "zod";
import { MCP_LIMITS } from "@robinhood-agent/config";
import {
  MCP_CONNECTION_SOURCES,
  MCP_TOOL_DRIFT_STATUSES,
  MCP_TOOL_PERMISSIONS,
  MCP_TRANSPORTS,
  mcpAuthTypeSchema,
  mcpConnectionStatusSchema,
  mcpToolDriftStatusSchema,
  mcpToolPermissionSchema,
  mcpToolRiskSchema,
} from "./domain-constants.js";

export { mcpAuthTypeSchema, mcpConnectionStatusSchema, mcpToolDriftStatusSchema, mcpToolPermissionSchema, mcpToolRiskSchema };
export const mcpCatalogKeySchema = z.enum(["robinhood_trading", "coingecko", "dune"]);

export {
  MCP_CONNECTION_SOURCES,
  MCP_TOOL_DRIFT_STATUSES,
  MCP_TOOL_PERMISSIONS,
  MCP_TRANSPORTS,
};

/**
 * Narrowly validated API-key header allow-policy (C-22): only conservative
 * token header names are permitted. `Authorization` is handled exclusively by
 * the bearer credential type; cookie, forwarding, host, connection, transfer,
 * proxy, origin, referer, and `sec-*` headers are blocked at the outbound
 * header-policy layer in packages/remote-security.
 */
const allowedApiKeyHeaderSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9._-]{0,127}$/, "Invalid header name")
  .refine((value) => !/^(?:sec-|proxy-|x-forwarded-|x-real-)/i.test(value), "Header name is reserved")
  .refine(
    (value) =>
      ![
        "authorization",
        "cookie",
        "host",
        "connection",
        "upgrade",
        "transfer-encoding",
        "origin",
        "referer",
      ].includes(value.toLowerCase()),
    "Header name is reserved",
  );

const jsonObjectSchema = z.record(z.string(), z.unknown());

const connectionDisplayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => !/\p{Cc}/u.test(value), "Connection names cannot contain control characters");

const mcpToolIconSchema = z
  .object({
    src: z.string().min(1),
    mimeType: z.string().min(1).optional(),
    sizes: z.array(z.string().min(1)).optional(),
    theme: z.enum(["light", "dark"]).optional(),
  })
  .passthrough();

const mcpToolExecutionSchema = z
  .object({
    taskSupport: z.enum(["required", "optional", "forbidden"]).optional(),
  })
  .passthrough();

export const mcpToolDefinitionSchema = z
  .object({
    name: z.string().min(1).max(256),
    title: z.string().max(16_384).optional(),
    description: z
      .string()
      .max(16_384)
      .transform((value) => value.trim().replace(/\s+/g, " "))
      .optional(),
    icons: z.array(mcpToolIconSchema).optional(),
    inputSchema: jsonObjectSchema.refine(
      (schema) => schema["type"] === "object",
      "MCP tool input schemas must have an object root",
    ),
    outputSchema: jsonObjectSchema
      .refine((schema) => schema["type"] === "object", "MCP tool output schemas must have an object root")
      .optional(),
    annotations: jsonObjectSchema.optional(),
    execution: mcpToolExecutionSchema.optional(),
    _meta: jsonObjectSchema.optional(),
  })
  // Preserve extension fields so a server cannot change one without changing
  // the approval fingerprint merely because this client does not interpret it.
  .passthrough();

/** Decomposed semantic fingerprints of a discovered tool manifest (§5.3,
 *  §27.3). Every component is independently canonical so unrelated server
 *  changes never quarantine the wrong capability. */
export const toolFingerprintSetSchema = z
  .object({
    manifestFingerprint: z.string().length(64),
    inputSchemaFingerprint: z.string().length(64),
    outputSchemaFingerprint: z.string().length(64).nullable(),
    annotationFingerprint: z.string().length(64).nullable(),
    extensionFingerprint: z.string().length(64).nullable(),
  })
  .strict();

export type ToolFingerprintSet = z.infer<typeof toolFingerprintSetSchema>;

const credentialInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }).strict(),
  z.object({ type: z.literal("bearer"), token: z.string().min(1).max(16_384) }).strict(),
  z
    .object({
      type: z.literal("api_key_header"),
      headerName: allowedApiKeyHeaderSchema,
      token: z.string().min(1).max(16_384),
    })
    .strict(),
  z
    .object({
      type: z.literal("oauth2"),
      issuer: z.url().max(2_048).optional(),
      scopes: z.array(z.string().min(1).max(256)).max(32).default([]),
    })
    .strict(),
]);

export const createCustomConnectionSchema = z
  .object({
    displayName: connectionDisplayNameSchema,
    endpointUrl: z.url().max(MCP_LIMITS.endpointUrlLength),
    transport: z.literal("streamable_http").default("streamable_http"),
    auth: credentialInputSchema.optional(),
    credential: credentialInputSchema.optional(),
  })
  .strict()
  .refine((value) => !(value.auth && value.credential), "Use either auth or credential, not both")
  .refine((value) => Boolean(value.auth ?? value.credential), "Authentication configuration is required")
  .transform((value) => ({
    displayName: value.displayName,
    endpointUrl: value.endpointUrl,
    transport: value.transport,
    credential: value.auth ?? value.credential ?? { type: "none" as const },
  }));

export const connectCatalogSchema = z
  .object({
    catalogKey: mcpCatalogKeySchema,
    credential: credentialInputSchema.optional(),
  })
  .strict();

export const updateConnectionSchema = z
  .object({
    displayName: connectionDisplayNameSchema.optional(),
    endpointUrl: z.url().max(MCP_LIMITS.endpointUrlLength).optional(),
    enabled: z.boolean().optional(),
    auth: credentialInputSchema.optional(),
    credential: credentialInputSchema.optional(),
  })
  .strict()
  .refine((value) => !(value.auth && value.credential), "Use either auth or credential, not both")
  .refine((value) => Object.keys(value).length > 0, "At least one change is required")
  .transform(({ auth, credential, ...value }) => ({
    ...value,
    ...((auth ?? credential) ? { credential: auth ?? credential } : {}),
  }));

export const updateConnectionToolsSchema = z
  .object({
    tools: z
      .array(
        z
          .object({
            name: z.string().min(1).max(256),
            permission: mcpToolPermissionSchema,
            reviewedFingerprint: z.string().length(64),
          })
          .strict(),
      )
      .min(1)
      .max(MCP_LIMITS.discoveredToolsCeiling)
      .refine((tools) => new Set(tools.map((tool) => tool.name)).size === tools.length, "Tool names must be unique"),
  })
  .strict();

export const oauthCredentialEnvelopeSchema = z.object({
  version: z.literal(1),
  type: z.literal("oauth2"),
  userId: z.string().uuid(),
  connectionId: z.string().uuid(),
  endpointOrigin: z.string().url(),
  keyId: z.string().min(1).max(256),
  authFingerprint: z.string().length(64),
  issuer: z.string().url(),
  resource: z.string().url(),
  accessToken: z.string().min(1).max(65_536),
  refreshToken: z.string().min(1).max(65_536).optional(),
  tokenType: z
    .string()
    .regex(/^Bearer$/i)
    .optional(),
  scope: z.string().max(4_096).optional(),
  expiresAt: z.string().datetime().optional(),
  clientId: z.string().max(4_096).optional(),
  clientSecret: z.string().max(16_384).optional(),
  registrationAccessToken: z.string().max(65_536).optional(),
  tokenEndpoint: z.string().url(),
  revocationEndpoint: z.string().url().optional(),
  issuedAt: z.string().datetime(),
});

const staticCredentialEnvelopeBase = {
  version: z.literal(1),
  userId: z.string().uuid(),
  connectionId: z.string().uuid(),
  endpointOrigin: z.string().url(),
  keyId: z.string().min(1).max(256),
  authFingerprint: z.string().length(64),
  token: z.string().min(1).max(16_384),
  issuedAt: z.string().datetime(),
};
export const staticCredentialEnvelopeSchema = z.discriminatedUnion("type", [
  z.object({ ...staticCredentialEnvelopeBase, type: z.literal("bearer") }),
  z.object({
    ...staticCredentialEnvelopeBase,
    type: z.literal("api_key_header"),
    headerName: allowedApiKeyHeaderSchema,
  }),
]);

export const oauthFlowStateSchema = z.object({
  version: z.literal(1),
  userId: z.string().uuid(),
  connectionId: z.string().uuid(),
  configurationRevision: z.number().int().positive(),
  endpointOrigin: z.string().url(),
  endpointPathHash: z.string().length(64),
  authFingerprint: z.string().length(64),
  catalogRevision: z.string().min(1),
  state: z.string().min(32).max(512),
  codeVerifier: z.string().min(43).max(256),
  issuer: z.string().url(),
  resource: z.string().url(),
  callbackUrl: z.string().url(),
  scopes: z.array(z.string().min(1).max(256)).max(32),
  authorizationEndpoint: z.string().url(),
  tokenEndpoint: z.string().url(),
  issuerResponseRequired: z.boolean().default(false),
  revocationEndpoint: z.string().url().optional(),
  clientId: z.string().min(1).max(4_096),
  clientSecret: z.string().max(16_384).optional(),
  registrationAccessToken: z.string().max(65_536).optional(),
  enableAfterConnect: z.boolean(),
  expiresAt: z.string().datetime(),
});

export const externalToolResultSchema = z.object({
  kind: z.literal("connected_source_result"),
  source: z.object({ label: z.string(), tool: z.string() }),
  data: z.unknown(),
  truncated: z.boolean(),
});

/** Structured diagnostics (C-19): machine-readable, redacted, retry-aware. */
export const connectionDiagnosticSchema = z
  .object({
    code: z.string().min(1).max(160),
    category: z.enum([
      "configuration",
      "authentication",
      "transport",
      "protocol",
      "policy",
      "upstream",
    ]),
    operation: z.string().min(1).max(160),
    correlationId: z.string().min(1).max(160),
    retryable: z.boolean(),
    retryAfterSeconds: z.number().int().nonnegative().optional(),
    upstreamStatus: z.number().int().optional(),
    occurredAt: z.iso.datetime(),
    safeDetail: z.string().max(1024),
  })
  .strict();

export type McpAuthType = z.infer<typeof mcpAuthTypeSchema>;
export type McpConnectionStatus = z.infer<typeof mcpConnectionStatusSchema>;
export type McpToolRisk = z.infer<typeof mcpToolRiskSchema>;
export type McpToolDefinition = z.infer<typeof mcpToolDefinitionSchema>;
export type CredentialInput = z.infer<typeof credentialInputSchema>;
export type OAuthCredentialEnvelope = z.infer<typeof oauthCredentialEnvelopeSchema>;
export type StaticCredentialEnvelope = z.infer<typeof staticCredentialEnvelopeSchema>;
export type OAuthFlowState = z.infer<typeof oauthFlowStateSchema>;
