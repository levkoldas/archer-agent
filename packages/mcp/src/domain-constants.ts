import { z } from "zod";

/**
 * Single source of truth for MCP connection domain constants (C-01, C-16).
 * The Drizzle enum, package schemas, BFF serializers, and UI badges all derive
 * from these literal lists so drift is impossible.
 */

export const MCP_CONNECTION_STATUSES = [
  "pending",
  "verifying",
  "connected",
  "refresh_required",
  "needs_review",
  "unhealthy",
  "revoked",
  "error",
] as const;

export const MCP_AUTH_TYPES = ["none", "bearer", "api_key_header", "oauth2"] as const;

export const MCP_TOOL_RISKS = ["read", "preview", "side_effect", "blocked"] as const;

export const MCP_TOOL_PERMISSIONS = ["blocked", "allow_read"] as const;

export const MCP_TOOL_DRIFT_STATUSES = ["unreviewed", "approved", "changed", "removed"] as const;

export const MCP_CONNECTION_SOURCES = ["catalog", "custom"] as const;

export const MCP_TRANSPORTS = ["streamable_http"] as const;

export const mcpConnectionStatusSchema = z.enum(MCP_CONNECTION_STATUSES);
export type McpConnectionStatus = z.infer<typeof mcpConnectionStatusSchema>;

export const mcpAuthTypeSchema = z.enum(MCP_AUTH_TYPES);
export type McpAuthType = z.infer<typeof mcpAuthTypeSchema>;

export const mcpToolRiskSchema = z.enum(MCP_TOOL_RISKS);
export type McpToolRisk = z.infer<typeof mcpToolRiskSchema>;

export const mcpToolPermissionSchema = z.enum(MCP_TOOL_PERMISSIONS);
export const mcpToolDriftStatusSchema = z.enum(MCP_TOOL_DRIFT_STATUSES);
