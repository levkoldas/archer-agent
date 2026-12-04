/**
 * Package-internal primitives shared with the specialized Robinhood driver.
 * Web routes and UI code must use the high-level package entry point instead.
 */
import { guardedFetchCore } from "@robinhood-agent/remote-security";

export { credentialFingerprint, decryptCredentialEnvelope, encryptCredentialEnvelope } from "./credential-envelope.js";
export type { McpCredentialEnvelope } from "./credential-envelope.js";
export { invalidateDiscoveryCache, openDiscoveryCache } from "./discovery-cache.js";
export { getConnection, listConnectionTools } from "./repository.js";
export { getCatalogEntry } from "./catalog.js";
export { sanitizeMcpResult } from "./result-sanitizer.js";
export type { SanitizedMcpResult } from "./result-sanitizer.js";
export { mcpToolDefinitionSchema } from "./schemas.js";
export type { McpToolDefinition } from "./schemas.js";
export { fingerprintServerIdentity, fingerprintTool, fingerprintToolSet, stableJson } from "./tool-fingerprint.js";
export { validateJsonSchemaInput } from "./json-schema.js";
export { evaluateToolPolicy } from "./tool-policy.js";
export type { ToolPolicyDecision } from "./tool-policy.js";
export { connectedSourceModelOutput } from "./tool-adapter.js";
export {
  assertEgressContract,
  createArcherStreamableHttpTransport,
  createGuardedOAuthFetch,
  createMcpProtocolFetch,
  validateUrlForEgress,
} from "./transport.js";
export type { ArcherStreamableHttpTransportOptions } from "./transport.js";

/** Authorization-plane fetch that validates and pins each URL independently. */
export const publicGuardedFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  return guardedFetchCore(request, { origin: new URL(request.url).origin });
};
export { createStagedRotation, findStagedRotation, markStagedRotation, expireStagedRotations } from "./credential-rotation.js";
export type { McpServerSnapshot } from "./session.js";
export { MCP_CONNECTION_STATUSES, MCP_AUTH_TYPES, MCP_TOOL_RISKS } from "./domain-constants.js";
export { acquireMaintenanceLock } from "./maintenance-lock.js";
export type { MaintenanceLease } from "./maintenance-lock.js";
export { deriveCredentialState, deriveOperationalState, isStaleVerifying } from "./connection-state.js";
export type { ConnectionPersistenceStatus, OperationalState, PublicCredentialState } from "./connection-state.js";
export { classifyMcpError } from "./errors.js";
export type { McpErrorPhase } from "./errors.js";
export { endpointPathHash } from "@robinhood-agent/remote-security";
export { validateRemoteUrl } from "./url-policy.js";
export type { ValidatedEndpoint } from "./url-policy.js";
