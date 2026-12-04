/**
 * Shared connection lifecycle model.
 *
 * The persisted connection status and the product/UI state are deliberately
 * different enums. `connected` is a strong invariant (credentials + successful
 * MCP initialization + completed discovery + health evidence). The operational
 * state adds the derived product semantics used by cards, drawers, and action
 * eligibility so the same derivation is not reconstructed independently in
 * every route or component (C-24). The persisted status type is imported from
 * the single shared domain-constants source of truth; the browser never
 * reimplements this state machine.
 */

import { getEnv } from "@robinhood-agent/config";
import type { McpConnectionStatus } from "./domain-constants.js";

export type { McpConnectionStatus as ConnectionPersistenceStatus };

export type OperationalState =
  | "unconfigured"
  | "authorizing"
  | "verifying"
  | "unavailable"
  | "refresh_required"
  | "discovery_required"
  | "no_eligible_tools"
  | "needs_review"
  | "ready_disabled"
  | "ready_enabled";

export type PublicCredentialState = "missing" | "configured" | "refresh_required" | "revoked";

/** A `verifying` row whose claim is older than the maintenance lease bound is
 * stale (the process that claimed it died); it must not display as verifying
 * forever. */
export function isStaleVerifying(updatedAt: Date | string | null): boolean {
  if (!updatedAt) return false;
  const time = typeof updatedAt === "string" ? new Date(updatedAt).getTime() : updatedAt.getTime();
  if (!Number.isFinite(time)) return false;
  const leaseBoundMs = Math.max(getEnv().MCP_INITIALIZATION_TIMEOUT_MS * 4, 30_000);
  return Date.now() - time >= leaseBoundMs;
}

export function deriveCredentialState(input: {
  status: McpConnectionStatus;
  configured: boolean;
  expiresAt?: Date | string | null;
}): PublicCredentialState {
  if (input.status === "revoked") return "revoked";
  if (!input.configured) return "missing";
  if (input.status === "refresh_required") return "refresh_required";
  if (input.expiresAt) {
    const expiry = typeof input.expiresAt === "string" ? new Date(input.expiresAt).getTime() : input.expiresAt.getTime();
    if (Number.isFinite(expiry) && expiry <= Date.now()) return "refresh_required";
  }
  return "configured";
}

export function deriveOperationalState(input: {
  status: McpConnectionStatus;
  setupExpired: boolean;
  enabled: boolean;
  credentialConfigured: boolean;
  lastDiscoveredAt: Date | string | null;
  lastHealthyAt: Date | string | null;
  approvedReadToolCount: number;
  eligibleReadToolCount: number;
}): OperationalState {
  const { status } = input;
  if (status === "revoked") return "unconfigured";
  if (status === "pending") return input.setupExpired ? "unconfigured" : "authorizing";
  if (status === "verifying") return "verifying";
  if (status === "refresh_required") return "refresh_required";
  if (status === "error") return "unavailable";
  if (status === "unhealthy") return "unavailable";
  if (status === "needs_review") return "needs_review";
  if (status === "connected") {
    if (!input.credentialConfigured) return "unconfigured";
    if (!input.lastDiscoveredAt) return "discovery_required";
    if (!input.lastHealthyAt) return "unavailable";
    if (input.approvedReadToolCount === 0) {
      return input.eligibleReadToolCount === 0 ? "no_eligible_tools" : "needs_review";
    }
    return input.enabled ? "ready_enabled" : "ready_disabled";
  }
  return "unconfigured";
}
