import { A2A_LIMITS } from "@robinhood-agent/config";
import { z } from "zod";

/**
 * A2A protocol domain constants. All Archer-owned persisted/input types derive
 * from Zod schemas; official A2A protocol objects come from the pinned SDK.
 */

export const A2A_PROTOCOL_VERSION = "1.0" as const;
export const A2A_POLICY_REVISION = "a2a-delegation-policy-2026-08-30";

export const A2A_CONNECTION_STATUSES = [
  "pending",
  "verifying",
  "connected",
  "auth_required",
  "needs_review",
  "unhealthy",
  "revoked",
  "error",
] as const;

export const A2A_OUTBOUND_BINDINGS = ["http_json", "jsonrpc"] as const;
export const A2A_BINDINGS = [...A2A_OUTBOUND_BINDINGS, "grpc"] as const;

export const A2A_AUTH_TYPES = ["none", "bearer", "api_key_header", "oauth2"] as const;

export const A2A_TRUST_STATUSES = ["unsigned", "verified", "verification_failed", "key_unavailable", "revoked"] as const;

export const A2A_SKILL_PERMISSIONS = ["blocked", "allow_delegate"] as const;

export const A2A_SKILL_RISKS = [
  "public_read_context",
  "private_read_context",
  "external_action_possible",
  "blocked",
] as const;

export const A2A_SKILL_DRIFT_STATUSES = ["unreviewed", "approved", "changed", "removed"] as const;

export const A2A_TASK_STATES = [
  "submitted",
  "working",
  "completed",
  "failed",
  "canceled",
  "input_required",
  "rejected",
  "auth_required",
] as const;

export const A2A_TASK_TERMINAL_STATES = ["completed", "failed", "canceled", "rejected"] as const;

export const A2A_DATA_SCOPES = [
  "user_instruction",
  "current_public_market_context",
  "bounded_conversation_excerpt",
  "public_equity_research",
  "portfolio_summary",
  "wallet_public_address",
] as const;

/** Permanently prohibited data categories (never delegated). */
export const A2A_PROHIBITED_DATA = [
  "system_prompts",
  "hidden_reasoning",
  "credentials",
  "full_conversation_history",
  "internal_diagnostics",
  "wallet_signing_material",
  "approval_secrets",
] as const;

export const PUBLIC_A2A_SKILL_IDS = [
  "market-research",
  "asset-explanation",
  "research-comparison",
  "archer-capabilities",
] as const;
export type PublicA2aSkillId = (typeof PUBLIC_A2A_SKILL_IDS)[number];

export const A2A_OPERATION_SCOPES = [
  "a2a:message:send",
  "a2a:message:stream",
  "a2a:task:read",
  "a2a:task:list",
  "a2a:task:cancel",
  "a2a:task:subscribe",
  "a2a:push:manage",
  "a2a:card:extended",
] as const;

export const A2A_TASK_STATE_SCHEMA = z.enum(A2A_TASK_STATES);
export type A2aTaskState = z.infer<typeof A2A_TASK_STATE_SCHEMA>;

export const A2A_DATA_SCOPE_SCHEMA = z.enum(A2A_DATA_SCOPES);
export type A2aDataScope = z.infer<typeof A2A_DATA_SCOPE_SCHEMA>;

export const A2A_BINDING_SCHEMA = z.enum(A2A_BINDINGS);
export type A2aBinding = z.infer<typeof A2A_BINDING_SCHEMA>;
export const A2A_OUTBOUND_BINDING_SCHEMA = z.enum(A2A_OUTBOUND_BINDINGS);
export type OutboundA2aBinding = z.infer<typeof A2A_OUTBOUND_BINDING_SCHEMA>;

export const A2A_TRUST_STATUS_SCHEMA = z.enum(A2A_TRUST_STATUSES);
export type A2aTrustStatus = z.infer<typeof A2A_TRUST_STATUS_SCHEMA>;

export const A2A_LIMITS_SCHEMA = z.object({
  instructionChars: z.number().int().positive().default(A2A_LIMITS.instructionChars),
  maxParts: z.number().int().positive().default(A2A_LIMITS.maxParts),
  maxMessageBytes: z.number().int().positive().default(A2A_LIMITS.maxMessageBytes),
  maxArtifactBytes: z.number().int().positive().default(A2A_LIMITS.maxArtifactBytes),
  maxHistoryMessages: z.number().int().positive().default(A2A_LIMITS.maxHistoryMessages),
  maxPageSize: z.number().int().positive().default(A2A_LIMITS.maxPageSize),
  maxDelegationDepth: z.number().int().positive().default(A2A_LIMITS.delegationDepth),
});

export const A2A_CATALOG_REVISION = "a2a-catalog-2026-08-30";
