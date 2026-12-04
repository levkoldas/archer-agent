/**
 * Immutable principal context supplied by the authenticated request handler
 * (§13.2). Task-store and task-service calls are scoped through this context;
 * a global store whose get(taskId) cannot enforce ownership is never used.
 */
export type A2aPrincipalContext = {
  principalId: string;
  tenantId: string;
  kind: "oidc_subject" | "service_token" | "internal_user";
  /** Optional mapping to an Archer user (never auto-exposes private data). */
  userId?: string;
  /** Allowed operation scopes (a2a:message:send etc.). */
  operationScopes: readonly string[];
  /** Allowed skill scopes (a2a:skill:market-research etc.). */
  skillScopes: readonly string[];
};
