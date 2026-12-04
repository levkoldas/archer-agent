import { canonicalizeRemoteUrl, RemoteBoundaryError } from "@robinhood-agent/remote-security";
import type { AgentCard } from "@a2a-js/sdk";
import { A2aError } from "./errors.js";
import { fingerprintInterface } from "./card-fingerprint.js";
import type { A2aBinding } from "./constants.js";

/**
 * Normalize recognized bindings from an official Agent Card. Unknown protocols
 * are not reinterpreted as HTTP; known but unsupported interfaces can be reviewed.
 */
export type NormalizedA2aInterface = {
  url: string;
  origin: string;
  pathHash: string;
  binding: A2aBinding;
  protocolVersion: string;
  tenant: string | null;
  extensionMetadata: Record<string, unknown>;
  interfaceFingerprint: string;
};

type NormalizedA2aSkill = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples: string[];
  inputModes: string[];
  outputModes: string[];
  securityRequirements: Record<string, unknown>;
  extensionMetadata: Record<string, unknown>;
};

export type NormalizedAgentCard = {
  name: string;
  description: string;
  version: string;
  provider: { url: string; organization: string } | null;
  interfaces: NormalizedA2aInterface[];
  capabilities: Record<string, unknown>;
  securitySchemes: Record<string, unknown>;
  securityRequirements: unknown[];
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: NormalizedA2aSkill[];
  signatures: unknown[];
};

function bindingFor(value: string): A2aBinding | undefined {
  if (value === "HTTP+JSON") return "http_json";
  if (value === "JSONRPC") return "jsonrpc";
  if (value === "GRPC") return "grpc";
}

export function normalizeAgentCard(card: AgentCard): NormalizedAgentCard {
  if (!card.name || typeof card.name !== "string" || card.name.length > 256) {
    throw new A2aError("a2a_malformed_request");
  }
  if (card.supportedInterfaces.length > 32) throw new A2aError("a2a_malformed_request");
  const seen = new Set<string>();
  const interfaces: NormalizedA2aInterface[] = card.supportedInterfaces.flatMap((iface) => {
    const binding = bindingFor(iface.protocolBinding);
    if (!binding) return [];
    try {
      const { url, origin, pathHash } = canonicalizeRemoteUrl(iface.url, { requireHttps: false });
      const interfaceFingerprint = fingerprintInterface({
        url: url.href, protocolBinding: iface.protocolBinding,
        protocolVersion: iface.protocolVersion, tenant: iface.tenant,
      });
      if (seen.has(interfaceFingerprint)) return [];
      seen.add(interfaceFingerprint);
      return [{
        url: url.href, origin, pathHash, binding,
        protocolVersion: iface.protocolVersion,
        tenant: iface.tenant || null,
        extensionMetadata: {},
        interfaceFingerprint,
      }];
    } catch (error) {
      if (error instanceof RemoteBoundaryError) return [];
      throw error;
    }
  });
  if (new Set(card.skills.map((skill) => skill.id)).size !== card.skills.length) {
    throw new A2aError("a2a_malformed_request");
  }
  const skills: NormalizedA2aSkill[] = (card.skills ?? []).map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    tags: skill.tags ?? [],
    examples: skill.examples ?? [],
    inputModes: skill.inputModes ?? [],
    outputModes: skill.outputModes ?? [],
    securityRequirements: (skill.securityRequirements ?? []) as unknown as Record<string, unknown>,
    extensionMetadata: {},
  }));
  return {
    name: card.name,
    description: card.description ?? "",
    version: card.version ?? "",
    provider: card.provider
      ? { url: card.provider.url ?? "", organization: card.provider.organization ?? "" }
      : null,
    interfaces,
    capabilities: (card.capabilities ?? {}) as unknown as Record<string, unknown>,
    securitySchemes: card.securitySchemes ?? {},
    securityRequirements: card.securityRequirements ?? [],
    defaultInputModes: card.defaultInputModes ?? [],
    defaultOutputModes: card.defaultOutputModes ?? [],
    skills,
    signatures: card.signatures ?? [],
  };
}
