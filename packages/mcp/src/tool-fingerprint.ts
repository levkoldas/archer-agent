import { createHash } from "node:crypto";
import type { McpToolDefinition } from "./schemas.js";
import type { ToolFingerprintSet } from "./schemas.js";

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([key, child]) => [key, normalize(child)]),
  );
}

/** Deterministic canonical JSON serialization (stable key order). */
export function stableJson(value: unknown): string {
  return JSON.stringify(normalize(value)) ?? "null";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function fingerprintJson(value: unknown): string {
  return sha256(stableJson(value));
}
export function fingerprintToolManifest(tool: McpToolDefinition): ToolFingerprintSet {
  const { inputSchema, outputSchema, annotations, _meta, icons, execution, ...core } = tool;
  const extensionFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(tool)) {
    if (!["name", "title", "description", "icons", "inputSchema", "outputSchema", "annotations", "execution", "_meta"].includes(key)) {
      extensionFields[key] = value;
    }
  }
  return {
    manifestFingerprint: fingerprintJson({
      ...core,
      title: tool.title ?? "",
      description: tool.description ?? "",
      icons: icons ?? [],
      execution: execution ?? {},
    }),
    inputSchemaFingerprint: fingerprintJson(inputSchema),
    outputSchemaFingerprint: outputSchema ? fingerprintJson(outputSchema) : null,
    annotationFingerprint: annotations ? fingerprintJson(annotations) : null,
    extensionFingerprint:
      Object.keys(extensionFields).length > 0 || _meta ? fingerprintJson({ extensionFields, _meta: _meta ?? {} }) : null,
  };
}

type ToolFingerprintContext = {
  serverName?: string;
  serverVersion?: string;
  serverInfo?: Record<string, unknown>;
  protocolVersion?: string;
  serverCapabilities?: Record<string, unknown>;
  endpointOrigin: string;
  endpointPathHash: string;
  policyRevision: string;
};

/**
 * Aggregate discovered fingerprint: decomposed manifest fingerprints bound to
 * the connection identity, server identity, negotiated protocol era, and
 * policy revision. The per-tool manifest fingerprint intentionally excludes
 * global server identity/capability metadata so a server-name/version change
 * can trigger connection review without producing misleading per-tool diffs
 * (§27.3).
 */
export function fingerprintTool(tool: McpToolDefinition, context: ToolFingerprintContext): string {
  const decomposed = fingerprintToolManifest(tool);
  return sha256(
    stableJson({
      decomposed,
      serverIdentity: {
        name: context.serverName ?? null,
        version: context.serverVersion ?? null,
      },
      endpointIdentity: {
        origin: context.endpointOrigin,
        pathHash: context.endpointPathHash,
      },
      protocolRevision: context.protocolVersion ?? null,
      catalogPolicyRevision: context.policyRevision,
    }),
  );
}

export function fingerprintToolSet(tools: readonly { name: string; fingerprint: string }[]): string {
  const ordered = [...tools]
    .sort((left, right) => compareCodeUnits(left.name, right.name))
    .map((tool) => `${tool.name}\u0000${tool.fingerprint}`)
    .join("\n");
  return sha256(ordered);
}

/** Server identity fingerprint: name/version/info/capabilities + negotiated version. */
export function fingerprintServerIdentity(identity: {
  name?: string;
  version?: string;
  serverInfo?: Record<string, unknown>;
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
}): string {
  return sha256(stableJson(identity));
}
