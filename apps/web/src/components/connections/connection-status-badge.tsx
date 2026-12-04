"use client";

import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { mcpConnectionStatusSchema } from "@robinhood-agent/mcp/constants";
import type { OperationalState } from "@robinhood-agent/mcp";

/**
 * Status presentation (§18.3): imports the serialized operational-state type
 * from the package and maintains an exhaustive presentation map. The browser
 * never reimplements the state machine; persisted protocol facts are derived
 * by the shared function on the server.
 */

/** Persisted connection status — single source of truth from the package
 *  (C-01); round-trips DB → domain → API → UI without parse failure. */
export const connectionPersistenceStatusSchema = mcpConnectionStatusSchema;
export type ConnectionPersistenceStatus = z.infer<typeof connectionPersistenceStatusSchema>;

export const connectionDisplayStatusSchema = z.enum([
  "not_configured",
  "connecting",
  "verifying",
  "setup_expired",
  "ready",
  "discovery_required",
  "no_eligible_tools",
  "refresh_required",
  "needs_review",
  "unhealthy",
  "revoked",
  "error",
]);
export type ConnectionDisplayStatus = z.infer<typeof connectionDisplayStatusSchema>;

/** Exhaustive presentation map keyed by the shared operational state. */
const OPERATIONAL_PRESENTATION: Record<OperationalState, ConnectionDisplayStatus> = {
  unconfigured: "not_configured",
  authorizing: "connecting",
  verifying: "verifying",
  unavailable: "unhealthy",
  refresh_required: "refresh_required",
  discovery_required: "discovery_required",
  no_eligible_tools: "no_eligible_tools",
  needs_review: "needs_review",
  ready_disabled: "ready",
  ready_enabled: "ready",
};

export function displayStatusForOperationalState(
  operationalState: string | null | undefined,
  fallback: ConnectionDisplayStatus,
): ConnectionDisplayStatus {
  if (!operationalState) return fallback;
  return OPERATIONAL_PRESENTATION[operationalState as OperationalState] ?? fallback;
}

function connectionStatusLabel(status: ConnectionDisplayStatus, enabled?: boolean): string {
  if (status === "ready" && enabled === false) return "Connected · disabled";
  const labels: Record<ConnectionDisplayStatus, string> = {
    not_configured: "Not configured",
    connecting: "Setup in progress",
    verifying: "Verifying",
    setup_expired: "Setup expired",
    ready: "Enabled",
    discovery_required: "Discovery required",
    no_eligible_tools: "No eligible tools",
    refresh_required: "Reconnect required",
    needs_review: "Tool review required",
    unhealthy: "Unavailable",
    revoked: "Disconnected",
    error: "Needs attention",
  };
  return labels[status];
}

export function ConnectionStatusBadge({ status, enabled }: { status: ConnectionDisplayStatus; enabled?: boolean }) {
  const attention = [
    "setup_expired",
    "refresh_required",
    "needs_review",
    "unhealthy",
    "error",
    "discovery_required",
    "no_eligible_tools",
  ].includes(status);
  return (
    <Badge variant={attention ? "destructive" : status === "ready" && enabled ? "default" : "secondary"}>
      {connectionStatusLabel(status, enabled)}
    </Badge>
  );
}
