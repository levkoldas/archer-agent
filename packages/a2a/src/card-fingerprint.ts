import { createHash } from "node:crypto";
import type { AgentCard, AgentSkill } from "@a2a-js/sdk";

/**
 * Canonical Agent Card fingerprints (§27.1). Deterministic canonical JSON with
 * explicit default normalization based on the official A2A
 * signing/canonicalization rules. Object insertion order and raw response
 * bytes are never the only semantic identity.
 */

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined && child !== null && child !== "" && child !== 0 && child !== false)
    .sort(([a], [b]) => compareCodeUnits(a, b));
  if (entries.length === 0) return undefined;
  return Object.fromEntries(
    entries
      .map(([key, child]) => [key, normalize(child)] as const)
      .filter(([, child]) => child !== undefined),
  );
}

export function stableJson(value: unknown): string {
  return JSON.stringify(normalize(value)) ?? "null";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

type AgentCardFingerprints = {
  identityFingerprint: string;
  interfaceSetFingerprint: string;
  capabilityFingerprint: string;
  securityFingerprint: string;
  skillFingerprints: Record<string, string>;
  signatureSetFingerprint: string;
  aggregateFingerprint: string;
};

function fingerprintCardIdentity(card: AgentCard): string {
  return sha256(
    stableJson({
      name: card.name,
      description: card.description,
      version: card.version,
      provider: card.provider ?? null,
      iconUrl: card.iconUrl ?? null,
    }),
  );
}

function fingerprintInterfaceSet(card: AgentCard): string {
  return sha256(
    stableJson({
      interfaces: card.supportedInterfaces.map((iface) => ({
        url: iface.url,
        protocolBinding: iface.protocolBinding,
        protocolVersion: iface.protocolVersion,
        tenant: iface.tenant ?? "",
      })),
    }),
  );
}

export function fingerprintInterface(iface: { url: string; protocolBinding: string; protocolVersion: string; tenant?: string }): string {
  return sha256(
    stableJson({
      url: iface.url,
      protocolBinding: iface.protocolBinding,
      protocolVersion: iface.protocolVersion,
      tenant: iface.tenant ?? "",
    }),
  );
}

function fingerprintCapabilities(card: AgentCard): string {
  return sha256(stableJson(card.capabilities ?? null));
}

function fingerprintSecurity(card: AgentCard): string {
  return sha256(stableJson({ schemes: card.securitySchemes ?? null, requirements: card.securityRequirements ?? null }));
}

function fingerprintSkill(skill: AgentSkill): string {
  return sha256(
    stableJson({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags,
      examples: skill.examples,
      inputModes: skill.inputModes,
      outputModes: skill.outputModes,
      securityRequirements: skill.securityRequirements ?? [],
    }),
  );
}

function fingerprintSignatureSet(card: AgentCard): string {
  return sha256(
    stableJson(
      (card.signatures ?? []).map((signature) => ({
        protected: signature.protected,
        signature: signature.signature,
        header: signature.header ?? null,
      })),
    ),
  );
}

export function computeAgentCardFingerprints(card: AgentCard): AgentCardFingerprints {
  const skillFingerprints = Object.fromEntries(card.skills.map((skill) => [skill.id, fingerprintSkill(skill)]));
  // Compute each fingerprint once and reuse it for both the aggregate hash and
  // the returned object.
  const identityFingerprint = fingerprintCardIdentity(card);
  const interfaceSetFingerprint = fingerprintInterfaceSet(card);
  const capabilityFingerprint = fingerprintCapabilities(card);
  const securityFingerprint = fingerprintSecurity(card);
  const signatureSetFingerprint = fingerprintSignatureSet(card);
  const aggregate = sha256(
    stableJson({
      identity: identityFingerprint,
      interfaces: interfaceSetFingerprint,
      capabilities: capabilityFingerprint,
      security: securityFingerprint,
      skills: skillFingerprints,
      signatures: signatureSetFingerprint,
    }),
  );
  return {
    identityFingerprint,
    interfaceSetFingerprint,
    capabilityFingerprint,
    securityFingerprint,
    skillFingerprints,
    signatureSetFingerprint,
    aggregateFingerprint: aggregate,
  };
}
