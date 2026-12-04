/**
 * High-level A2A domain APIs. Protocol types are imported from the pinned SDK;
 * Archer-owned persisted/input types derive from Zod. This package is a
 * separate domain from MCP — it shares transport-hardening primitives through
 * packages/remote-security only.
 */

// Constants and domain schemas
export {
  A2A_AUTH_TYPES,
  A2A_BINDINGS,
  A2A_CONNECTION_STATUSES,
  A2A_DATA_SCOPES,
  A2A_LIMITS_SCHEMA,
  A2A_OPERATION_SCOPES,
  A2A_POLICY_REVISION,
  A2A_PROHIBITED_DATA,
  A2A_PROTOCOL_VERSION,
  A2A_SKILL_DRIFT_STATUSES,
  A2A_SKILL_PERMISSIONS,
  A2A_SKILL_RISKS,
  A2A_TASK_STATES,
  A2A_TASK_STATE_SCHEMA,
  A2A_TASK_TERMINAL_STATES,
  A2A_TRUST_STATUSES,
  PUBLIC_A2A_SKILL_IDS,
} from "./constants.js";
export type {
  A2aBinding,
  A2aDataScope,
  A2aTaskState,
  A2aTrustStatus,
  PublicA2aSkillId,
} from "./constants.js";

export {
  createA2aConnectionSchema,
  createOrResumeA2aTaskCommandSchema,
  delegateToAgentInputSchema,
  updateA2aConnectionSchema,
  updateA2aSkillPolicySchema,
} from "./schemas.js";
export type {
  A2aCatalogEntry,
  CreateA2aConnectionInput,
  CreateOrResumeA2aTaskCommand,
  UpdateA2aConnectionInput,
} from "./schemas.js";
export { A2aError } from "./errors.js";
export { A2aTaskService } from "./task-service.js";
export { a2aConnectionService } from "./connection-service.js";
export { a2aPushService } from "./push-service.js";
export { buildPublicAgentCard, buildExtendedAgentCard } from "./agent-card.js";
export { delegationToolName, createDelegationTool } from "./delegation-tool.js";
export type { DelegationToolRuntime } from "./delegation-tool.js";
export { executeOutboundDelegation } from "./outbound-client.js";
export { sanitizeRemoteResult, contentHash } from "./result-sanitizer.js";
export type { SanitizedA2aResult } from "./result-sanitizer.js";
export { buildOutboundMessage, normalizeInboundParts } from "./data-release.js";
export type { DataReleaseManifest } from "./data-release.js";
export { inboundPolicyForSkill } from "./inbound-skill-policy.js";
export type { A2aPrincipalContext } from "./principal-context.js";
export { a2aCatalogEntrySchema, A2A_CATALOG_REVISION, getA2aCatalogEntry } from "./catalog.js";
