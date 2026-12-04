import { A2A_LIMITS } from "@robinhood-agent/config";
import { z } from "zod";
import { isAllowedOutboundHeader } from "@robinhood-agent/remote-security";
import { A2A_OUTBOUND_BINDING_SCHEMA, A2A_DATA_SCOPES, A2A_SKILL_PERMISSIONS } from "./constants.js";

/** Archer-owned boundary schemas. Official A2A protocol objects are parsed by
 *  the pinned SDK and normalized into these domain commands. */

const uuidSchema = z.string().uuid();
const boundedText = (max: number) => z.string().trim().min(1).max(max);
const revisionSchema = z.number().int().positive();
const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

export { uuidSchema };

const guardedHttpsUrlInputSchema = z
  .string()
  .url()
  .max(2_048)
  .refine((value) => value.startsWith("https:"), "Agent Card URLs must use HTTPS");

export const connectionDisplayNameSchema = boundedText(64).refine(
  (value) => !/\p{Cc}/u.test(value),
  "Connection names cannot contain control characters",
);

export const a2aCredentialHeaderNameSchema = z.string().refine((name) => {
  const lower = name.toLowerCase();
  return isAllowedOutboundHeader(name) && !["authorization", "accept", "content-type"].includes(lower) &&
    !lower.startsWith("a2a-");
}, "This header is reserved for the transport");

const a2aCredentialInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }).strict(),
  z.object({ type: z.literal("bearer"), token: z.string().min(1).max(16_384) }).strict(),
  z
    .object({
      type: z.literal("api_key_header"),
      headerName: a2aCredentialHeaderNameSchema,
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

export const createA2aConnectionSchema = z
  .object({
    displayName: connectionDisplayNameSchema,
    agentCardUrl: guardedHttpsUrlInputSchema,
    preferredBinding: A2A_OUTBOUND_BINDING_SCHEMA.optional(),
    credential: a2aCredentialInputSchema.default({ type: "none" }),
  })
  .strict();
export type CreateA2aConnectionInput = z.infer<typeof createA2aConnectionSchema>;

export const updateA2aConnectionSchema = z
  .object({
    displayName: connectionDisplayNameSchema.optional(),
    enabled: z.boolean().optional(),
    credential: a2aCredentialInputSchema.optional(),
    expectedConfigurationRevision: revisionSchema.optional(),
    expectedCardRevision: revisionSchema.optional(),
  })
  .strict()
  .refine((value) => value.displayName !== undefined || value.enabled !== undefined || value.credential !== undefined,
    "At least one change is required");
export type UpdateA2aConnectionInput = z.infer<typeof updateA2aConnectionSchema>;

export const updateA2aSkillPolicySchema = z
  .object({
    expectedConfigurationRevision: revisionSchema,
    expectedCardRevision: revisionSchema,
    expectedDiscoveredFingerprint: fingerprintSchema,
    permission: z.enum(A2A_SKILL_PERMISSIONS),
    enabled: z.boolean(),
    allowedDataScopes: z.array(z.literal("user_instruction")).max(1),
  })
  .strict();

export const a2aCatalogEntrySchema = z
  .object({
    key: z.string().min(1),
    displayName: z.string().min(1),
    cardUrl: z.url(),
    expectedOrigin: z.url(),
    expectedAgentName: z.string().min(1),
    requiredVerifiedSignerKids: z.array(z.string().min(1)).min(1),
    supportedBindings: z.array(A2A_OUTBOUND_BINDING_SCHEMA).min(1),
    supportedProtocolVersions: z.array(z.literal("1.0")).min(1),
    permittedSkillIds: z.array(z.string().min(1)),
    requiredSecuritySchemes: z.array(z.string().min(1)),
    defaultDataScopePolicy: z.enum(A2A_DATA_SCOPES).array(),
    catalogRevision: z.number().int().positive(),
  })
  .strict();
export type A2aCatalogEntry = z.infer<typeof a2aCatalogEntrySchema>;

/** Delegation tool input — Archer-owned schema, never the remote skill's
 *  arbitrary request schema (§15.8). */
export const delegateToAgentInputSchema = z
  .object({
    instruction: z.string().trim().min(1).max(A2A_LIMITS.instructionChars),
  })
  .strict();

/** A2A task normalization command (§12.1). */
export const createOrResumeA2aTaskCommandSchema = z
  .object({
    taskId: z.string().min(1).max(256).optional(),
    skillId: z.string().min(1).max(256).optional(),
    contextId: z.string().min(1).max(256).optional(),
    messageId: z.string().min(1).max(256),
    initialMessageParts: z.array(z.unknown()).min(1).max(A2A_LIMITS.maxParts),
    acceptedOutputModes: z.array(z.enum(["text/plain", "application/json"])).max(4).default(["text/plain"]),
    historyLength: z.number().int().nonnegative().max(A2A_LIMITS.maxHistoryMessages).optional(),
    idempotencyKey: z.string().min(1).max(256).optional(),
    requestMetadata: z
      .record(z.string(), z.unknown())
      .refine((value) => Object.keys(value).length <= 64, "metadata key count exceeds limit")
      .default({}),
  })
  .strict();
export type CreateOrResumeA2aTaskCommand = z.infer<typeof createOrResumeA2aTaskCommandSchema>;

export const a2aEventNotificationSchema = z
  .object({
    taskId: uuidSchema,
    sequence: z.string().regex(/^\d+$/),
    stateRevision: z.string().regex(/^\d+$/),
  })
  .strict();

export const connectionDiagnosticSchema = z
  .object({
    code: z.string().min(1).max(160),
    category: z.enum(["configuration", "authentication", "transport", "protocol", "policy", "upstream"]),
    operation: z.string().min(1).max(160),
    correlationId: z.string().min(1).max(160),
    retryable: z.boolean(),
    retryAfterSeconds: z.number().int().nonnegative().optional(),
    upstreamStatus: z.number().int().optional(),
    occurredAt: z.iso.datetime(),
    safeDetail: z.string().max(1024),
  })
  .strict();
